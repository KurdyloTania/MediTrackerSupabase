// Уся логіка запиту. Залежності (БД, авторизація, модель) передаються ззовні,
// тому handler тестується без справжнього Supabase і Gemini.

import { errorResponse, jsonResponse, withCors } from "./_shared/http.ts";
import { MAX_BODY_BYTES, parseChatRequest } from "./_shared/validate.ts";
import type { DataSource } from "./tools/executor.ts";
import { type HistoryMessage, runAgent, type ToolCallRecord } from "./llm/agent.ts";
import { type LlmClient, LlmError, type LlmErrorKind } from "./llm/types.ts";

/** Скільки останніх повідомлень розмови передаємо моделі як контекст. */
export const HISTORY_LIMIT = 12;

export type Role = "user" | "assistant";

export interface SavedMessage {
  id: string;
  role: Role;
  content: string;
  created_at: string;
  /** Які інструменти викликала модель (назва + аргументи); для підпису "Використано: ..." у чаті. */
  tool_calls?: ToolCallRecord[] | null;
}

export interface UsageBegin {
  usageId: number | null;
  allowed: boolean;
  /** Через скільки секунд можна повторити, якщо запит не дозволено. */
  retryAfterSeconds: number;
}

export type UsageStatus = "ok" | "model_rate_limited" | "model_unavailable" | "error";

export interface UsageOutcome {
  status: UsageStatus;
  llmCalls: number;
  toolCalls: number;
  durationMs: number;
}

export interface Deps {
  /** Читання медичних даних користувача (через RLS). Використовують інструменти. */
  data: DataSource;
  /** Мовна модель (Gemini). У тестах підміняється заглушкою. */
  llm: LlmClient;
  now(): Date;
  /** Повертає користувача за перевіреним JWT або null. */
  authenticate(): Promise<{ id: string } | null>;
  /** Перевіряє, що розмова належить користувачу (через RLS). */
  conversationExists(conversationId: string): Promise<boolean>;
  /** Останні повідомлення розмови (від старих до нових), через RLS. */
  recentMessages(conversationId: string, limit: number): Promise<HistoryMessage[]>;
  /** Атомарно перевіряє ліміти запитань на користувача й реєструє запит. */
  beginUsage(userId: string): Promise<UsageBegin>;
  /** Дописує результат запиту (статус, кількість викликів, тривалість). Без тексту й даних. */
  finishUsage(usageId: number, outcome: UsageOutcome): Promise<void>;
  createConversation(userId: string, title: string): Promise<string>;
  saveMessage(
    userId: string,
    conversationId: string,
    role: Role,
    content: string,
    toolCalls?: ToolCallRecord[],
  ): Promise<SavedMessage>;
}

export type DepsFactory = (accessToken: string) => Deps;

export interface HandlerOptions {
  /** Origin-и браузерних сайтів, яким дозволено CORS. За замовчуванням - жодного. */
  allowedOrigins?: readonly string[];
}

export function makeHandler(createDeps: DepsFactory, options: HandlerOptions = {}) {
  const allowed = options.allowedOrigins ?? [];
  return async (req: Request): Promise<Response> => {
    const origin = req.headers.get("Origin");
    if (req.method === "OPTIONS") {
      return withCors(new Response(null, { status: 204 }), origin, allowed);
    }
    return withCors(await handle(req, createDeps), origin, allowed);
  };
}

async function handle(req: Request, createDeps: DepsFactory): Promise<Response> {
  if (req.method !== "POST") {
    return errorResponse(405, "method_not_allowed", "Дозволено лише POST.");
  }

  // 1. Авторизація
  const authHeader = req.headers.get("Authorization") ?? "";
  const match = /^Bearer\s+(.+)$/i.exec(authHeader);
  if (!match) {
    return errorResponse(401, "unauthorized", "Потрібна авторизація.");
  }
  const deps = createDeps(match[1]);

  try {
    const user = await deps.authenticate();
    if (!user) {
      return errorResponse(401, "unauthorized", "Сесія недійсна.");
    }

    // 2. Валідація тіла
    const text = await req.text();
    if (new TextEncoder().encode(text).length > MAX_BODY_BYTES) {
      return errorResponse(413, "payload_too_large", "Запит завеликий.");
    }
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      return errorResponse(400, "invalid_json", "Некоректний JSON.");
    }
    const parsed = parseChatRequest(json);
    if (!parsed.ok) {
      return errorResponse(400, "invalid_request", parsed.message);
    }
    const { message, conversationId, timezone } = parsed.value;

    // 3. Розмова: існуюча (власна) - перевіряємо й беремо історію; нова - створимо після відповіді
    let history: HistoryMessage[] = [];
    if (conversationId) {
      // Не розкриваємо, чи існує чужа розмова: для обох випадків 404.
      if (!(await deps.conversationExists(conversationId))) {
        return errorResponse(404, "not_found", "Розмову не знайдено.");
      }
      history = await deps.recentMessages(conversationId, HISTORY_LIMIT);
    }

    // 4. Ліміт запитань на користувача. Некоректні та чужі запити сюди не доходять,
    //    тож квоту не витрачають; заблокований запит модель не викликає.
    const usage = await deps.beginUsage(user.id);
    if (!usage.allowed || usage.usageId === null) {
      return userRateLimitedResponse(usage.retryAfterSeconds);
    }

    return await answerAndSave(deps, user.id, usage.usageId, {
      conversationId, history, message, timezone,
    });
  } catch (err) {
    if (err instanceof LlmError) return llmErrorResponse(err);
    // НЕ логуємо текст повідомлень - це потенційно медичні дані.
    console.error("ai-assistant error:", err instanceof Error ? err.name : "unknown");
    return errorResponse(500, "internal_error", "Сталася внутрішня помилка. Спробуйте пізніше.");
  }
}

interface AnswerArgs {
  conversationId: string | null;
  history: HistoryMessage[];
  message: string;
  timezone: string;
}

/** Модель + інструменти, збереження пари повідомлень, облік використання (у т.ч. при помилці). */
async function answerAndSave(
  deps: Deps,
  userId: string,
  usageId: number,
  args: AnswerArgs,
): Promise<Response> {
  const started = performance.now();
  const outcome: UsageOutcome = { status: "error", llmCalls: 0, toolCalls: 0, durationMs: 0 };
  try {
    const answer = await runAgent({
      llm: deps.llm,
      data: deps.data,
      history: args.history,
      userMessage: args.message,
      tz: args.timezone,
      now: deps.now(),
    });
    outcome.llmCalls = answer.llmCalls;
    outcome.toolCalls = answer.toolCalls.length;

    // Зберігаємо пару повідомлень лише після успішної відповіді
    const convId = args.conversationId ??
      await deps.createConversation(userId, args.message.slice(0, 60));
    await deps.saveMessage(userId, convId, "user", args.message);
    const saved = await deps.saveMessage(
      userId, convId, "assistant", answer.text,
      answer.toolCalls.length ? answer.toolCalls : undefined,
    );
    outcome.status = "ok";
    return jsonResponse({ conversation_id: convId, message: saved });
  } catch (err) {
    outcome.status = err instanceof LlmError ? usageStatusFor(err.kind) : "error";
    throw err;
  } finally {
    outcome.durationMs = Math.round(performance.now() - started);
    try {
      await deps.finishUsage(usageId, outcome);
    } catch {
      // Облік - допоміжний: його збій не повинен ламати відповідь користувачу.
      console.error("ai-assistant: usage finish failed");
    }
  }
}

function usageStatusFor(kind: LlmErrorKind): UsageStatus {
  if (kind === "rate_limited") return "model_rate_limited";
  if (kind === "unavailable") return "model_unavailable";
  return "error";
}

/** Користувач перевищив власний ліміт запитань (не ліміт моделі). */
function userRateLimitedResponse(retryAfter: number): Response {
  const wait = Math.max(1, Math.ceil(retryAfter));
  const daily = wait > 60; // вікно за хвилину не дає очікування довшого за 60 с
  return jsonResponse(
    {
      error: {
        code: "user_rate_limited",
        limit: daily ? "day" : "minute",
        retry_after_seconds: wait,
        message: daily
          ? "Ви вичерпали добовий ліміт запитань до асистента. Спробуйте пізніше."
          : `Забагато запитань підряд. Спробуйте за ${wait} с.`,
      },
    },
    429,
    { "Retry-After": String(wait) },
  );
}

/** Зрозумілі користувачу помилки моделі. У логи - лише тип і HTTP-статус, без вмісту. */
function llmErrorResponse(err: LlmError): Response {
  console.error("ai-assistant llm error:", err.kind, err.status ?? "", err.message);
  const make = (status: number, code: string, message: string, retryAfter?: number) =>
    jsonResponse(
      { error: { code, message, ...(retryAfter ? { retry_after_seconds: retryAfter } : {}) } },
      status,
      retryAfter ? { "Retry-After": String(retryAfter) } : {},
    );
  switch (err.kind) {
    case "rate_limited": {
      // Підказка клієнту, скільки чекати (з відповіді Google; за замовчуванням хвилина).
      const wait = Math.min(Math.max(err.retryAfterSeconds ?? 60, 1), 300);
      return make(429, "ai_rate_limited", `Асистент зараз перевантажений. Спробуйте за ${wait} с.`, wait);
    }
    case "unavailable":
      return make(503, "ai_unavailable", "Асистент тимчасово недоступний. Спробуйте пізніше.");
    case "not_configured":
      return make(503, "ai_not_configured", "Асистент ще не налаштований.");
    default:
      return make(502, "ai_error", "Не вдалося отримати відповідь асистента.");
  }
}