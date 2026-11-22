// Запуск: deno test --config deno.json handler_test.ts
import {
  type Deps, HISTORY_LIMIT, makeHandler, type Role, type UsageBegin, type UsageOutcome,
} from "./handler.ts";
import type { DataSource } from "./tools/executor.ts";
import type { HistoryMessage, ToolCallRecord } from "./llm/agent.ts";
import { LlmError, type Step } from "./llm/types.ts";
import { functionCall, modelText, scriptedLlm } from "./llm/test_helpers.ts";
import { assert, assertEquals } from "./testing.ts";

const USER = { id: "11111111-1111-1111-1111-111111111111" };
const OWN_CONV = "c1000000-0000-4000-8000-000000000001";
const FOREIGN_CONV = "c2000000-0000-4000-8000-000000000002";
const NEW_CONV = "c3000000-0000-4000-8000-000000000003";
const NOW = new Date("2026-11-02T13:21:00Z");

const emptyData: DataSource = {
  listMedications: () => Promise.resolve([]),
  listDoseLogs: () => Promise.resolve([]),
};

interface Opts {
  user?: { id: string } | null;
  failDb?: boolean;
  script?: Array<Step[] | Error>;
  history?: HistoryMessage[];
  usage?: UsageBegin;
  failUsageBegin?: boolean;
  failUsageFinish?: boolean;
}

function fakeDeps(opts: Opts = {}) {
  const saved: { role: Role; content: string; conv: string; toolCalls?: ToolCallRecord[] }[] = [];
  const created: string[] = [];
  const historyCalls: Array<[string, number]> = [];
  const begins: string[] = [];
  const finishes: Array<{ id: number; outcome: UsageOutcome }> = [];
  const llm = scriptedLlm(opts.script ?? [[modelText("Відповідь тесту")]]);
  const deps: Deps = {
    data: emptyData,
    llm,
    now: () => NOW,
    authenticate: () => Promise.resolve(opts.user === undefined ? USER : opts.user),
    conversationExists: (id) => {
      if (opts.failDb) return Promise.reject(new Error("db secret details"));
      return Promise.resolve(id === OWN_CONV);
    },
    recentMessages: (conv, limit) => {
      historyCalls.push([conv, limit]);
      return Promise.resolve(opts.history ?? []);
    },
    beginUsage: (userId) => {
      begins.push(userId);
      if (opts.failUsageBegin) return Promise.reject(new Error("usage secret details"));
      return Promise.resolve(opts.usage ?? { usageId: 7, allowed: true, retryAfterSeconds: 0 });
    },
    finishUsage: (id, outcome) => {
      finishes.push({ id, outcome });
      if (opts.failUsageFinish) return Promise.reject(new Error("finish failed"));
      return Promise.resolve();
    },
    createConversation: (_u, title) => {
      if (opts.failDb) return Promise.reject(new Error("db secret details"));
      created.push(title);
      return Promise.resolve(NEW_CONV);
    },
    saveMessage: (_u, conv, role, content, toolCalls) => {
      saved.push({ role, content, conv, toolCalls });
      return Promise.resolve({
        id: crypto.randomUUID(), role, content, created_at: new Date().toISOString(),
        tool_calls: toolCalls ?? null,
      });
    },
  };
  return { deps, saved, created, llm, historyCalls, begins, finishes };
}

function req(
  body: unknown,
  init: { method?: string; auth?: string | null; origin?: string } = {},
) {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (init.auth !== null) headers.Authorization = init.auth ?? "Bearer tok";
  if (init.origin) headers.Origin = init.origin;
  return new Request("http://x/ai-assistant", {
    method: init.method ?? "POST",
    headers,
    body: init.method === "GET" || init.method === "OPTIONS" ? undefined :
      typeof body === "string" ? body : JSON.stringify(body),
  });
}

const ok = { message: "Які ліки я приймаю?", timezone: "Europe/Kyiv" };
const status = async (h: ReturnType<typeof makeHandler>, r: Request) => (await h(r)).status;

// ---------------------------------------------------------------- базові перевірки

Deno.test("GET -> 405; без Authorization -> 401; недійсний токен -> 401", async () => {
  assertEquals(await status(makeHandler(() => fakeDeps().deps), req(null, { method: "GET" })), 405);
  assertEquals(await status(makeHandler(() => fakeDeps().deps), req(ok, { auth: null })), 401);
  assertEquals(await status(makeHandler(() => fakeDeps({ user: null }).deps), req(ok)), 401);
});

Deno.test("недійсний токен: ні модель, ні облік не викликаються", async () => {
  const f = fakeDeps({ user: null });
  await makeHandler(() => f.deps)(req(ok));
  assertEquals(f.llm.requests.length, 0);
  assertEquals(f.begins.length, 0);
});

for (const [name, body] of Object.entries({
  "порожнє повідомлення": { ...ok, message: "   " },
  "повідомлення не рядок": { ...ok, message: 42 },
  "задовге повідомлення": { ...ok, message: "а".repeat(2001) },
  "хибна часова зона": { ...ok, timezone: "Mars/Olympus" },
  "немає часової зони": { message: "привіт" },
  "conversation_id не UUID": { ...ok, conversation_id: "123" },
  "масив замість об'єкта": [1, 2],
})) {
  Deno.test(`валідація: ${name} -> 400, без моделі, без обліку, без збереження`, async () => {
    const f = fakeDeps();
    assertEquals(await status(makeHandler(() => f.deps), req(body)), 400);
    assertEquals(f.saved.length, 0);
    assertEquals(f.llm.requests.length, 0);
    assertEquals(f.begins.length, 0); // некоректні запити квоту не витрачають
  });
}

Deno.test("діагностичний вхід видалено: debug_tool сприймається як звичайний (некоректний) чат", async () => {
  const f = fakeDeps();
  const r = await makeHandler(() => f.deps)(req({ debug_tool: "get_medications", timezone: "Europe/Kyiv" }));
  assertEquals(r.status, 400);
  assertEquals(f.llm.requests.length, 0);
});

Deno.test("битий JSON -> 400; завеликий body -> 413", async () => {
  assertEquals(await status(makeHandler(() => fakeDeps().deps), req("{не json")), 400);
  assertEquals(await status(makeHandler(() => fakeDeps().deps), req({ ...ok, pad: "x".repeat(20000) })), 413);
});

// ---------------------------------------------------------------- успішні сценарії

Deno.test("нова розмова: відповідь моделі, розмова створюється ПІСЛЯ відповіді, 2 повідомлення, заголовок <=60", async () => {
  const f = fakeDeps();
  const r = await makeHandler(() => f.deps)(req({ ...ok, message: "Я".repeat(100) }));
  assertEquals(r.status, 200);
  const j = await r.json();
  assertEquals(j.conversation_id, NEW_CONV);
  assertEquals(j.message.role, "assistant");
  assertEquals(j.message.content, "Відповідь тесту");
  assertEquals(f.created.length, 1);
  assertEquals(f.created[0].length, 60);
  assertEquals(f.saved.map((s) => s.role), ["user", "assistant"]);
  assertEquals(f.historyCalls.length, 0);
});

Deno.test("існуюча власна розмова: історія береться з БД і передається моделі", async () => {
  const history: HistoryMessage[] = [
    { role: "user", content: "Привіт" },
    { role: "assistant", content: "Вітаю! Чим допомогти?" },
  ];
  const f = fakeDeps({ history });
  const r = await makeHandler(() => f.deps)(req({ ...ok, conversation_id: OWN_CONV }));
  assertEquals(r.status, 200);
  assertEquals((await r.json()).conversation_id, OWN_CONV);
  assertEquals(f.created.length, 0);
  assertEquals(f.historyCalls, [[OWN_CONV, HISTORY_LIMIT]]);
  assertEquals(f.llm.requests[0].input.map((s) => s.type), ["user_input", "model_output", "user_input"]);
});

Deno.test("чужа розмова -> 404, квота не витрачається, модель не викликається", async () => {
  const f = fakeDeps();
  const r = await makeHandler(() => f.deps)(req({ ...ok, conversation_id: FOREIGN_CONV }));
  assertEquals(r.status, 404);
  assertEquals(f.saved.length, 0);
  assertEquals(f.llm.requests.length, 0);
  assertEquals(f.begins.length, 0);
});

Deno.test("виклики інструментів зберігаються разом із відповіддю й повертаються клієнту", async () => {
  const f = fakeDeps({
    script: [[functionCall("c1", "get_schedule", { part_of_day: "evening" })], [modelText("Омепразол о 21:00")]],
  });
  const r = await makeHandler(() => f.deps)(req(ok));
  assertEquals(r.status, 200);
  const assistant = f.saved.find((s) => s.role === "assistant")!;
  assertEquals(assistant.toolCalls, [{ name: "get_schedule", args: { part_of_day: "evening" } }]);
  assertEquals(f.saved.find((s) => s.role === "user")!.toolCalls, undefined);
  assertEquals((await r.json()).message.tool_calls, [{ name: "get_schedule", args: { part_of_day: "evening" } }]);
});

// ---------------------------------------------------------------- ліміти на користувача

Deno.test("ліміт на користувача перевищено -> 429 user_rate_limited, модель НЕ викликається, нічого не зберігається", async () => {
  const f = fakeDeps({ usage: { usageId: null, allowed: false, retryAfterSeconds: 42 } });
  const r = await makeHandler(() => f.deps)(req(ok));
  assertEquals(r.status, 429);
  assertEquals(r.headers.get("Retry-After"), "42");
  const j = await r.json();
  assertEquals(j.error.code, "user_rate_limited");
  assertEquals(j.error.limit, "minute");
  assertEquals(j.error.retry_after_seconds, 42);
  assert(j.error.message.includes("42"), "повідомлення називає час очікування");
  assertEquals(f.llm.requests.length, 0);
  assertEquals(f.saved.length, 0);
  assertEquals(f.created.length, 0);
  assertEquals(f.finishes.length, 0); // заблокована спроба не реєструється й не закривається
});

Deno.test("добовий ліміт (очікування > 60 с) -> limit=day, окреме повідомлення", async () => {
  const f = fakeDeps({ usage: { usageId: null, allowed: false, retryAfterSeconds: 7200 } });
  const j = await (await makeHandler(() => f.deps)(req(ok))).json();
  assertEquals(j.error.limit, "day");
  assertEquals(j.error.retry_after_seconds, 7200);
  assert(j.error.message.includes("добовий"));
});

Deno.test("ліміт: некоректне значення очікування не ламає відповідь (мінімум 1 с)", async () => {
  const f = fakeDeps({ usage: { usageId: null, allowed: false, retryAfterSeconds: 0 } });
  const r = await makeHandler(() => f.deps)(req(ok));
  assertEquals(r.status, 429);
  assertEquals(r.headers.get("Retry-After"), "1");
});

Deno.test("облік: begin викликається для автентифікованого користувача, finish - зі статусом ok і лічильниками", async () => {
  const f = fakeDeps({
    script: [[functionCall("c1", "get_medications", {})], [modelText("Ось ваші ліки")]],
  });
  const r = await makeHandler(() => f.deps)(req(ok));
  assertEquals(r.status, 200);
  assertEquals(f.begins, [USER.id]);
  assertEquals(f.finishes.length, 1);
  assertEquals(f.finishes[0].id, 7);
  assertEquals(f.finishes[0].outcome.status, "ok");
  assertEquals(f.finishes[0].outcome.llmCalls, 2);
  assertEquals(f.finishes[0].outcome.toolCalls, 1);
  assert(f.finishes[0].outcome.durationMs >= 0);
});

for (const [kind, expected] of [
  ["rate_limited", "model_rate_limited"],
  ["unavailable", "model_unavailable"],
  ["auth", "error"],
  ["bad_request", "error"],
  ["bad_response", "error"],
  ["not_configured", "error"],
] as const) {
  Deno.test(`помилка моделі ${kind}: статус обліку ${expected}`, async () => {
    const f = fakeDeps({ script: [new LlmError(kind, `Gemini ${kind}`, 429)] });
    await makeHandler(() => f.deps)(req(ok));
    assertEquals(f.finishes.length, 1);
    assertEquals(f.finishes[0].outcome.status, expected);
  });
}

Deno.test("збій збереження після успішної відповіді моделі: 500 і статус обліку error (а не ok)", async () => {
  const f = fakeDeps({ failDb: true });
  const r = await makeHandler(() => f.deps)(req(ok));
  assertEquals(r.status, 500);
  assertEquals(f.finishes[0].outcome.status, "error");
  assertEquals(f.finishes[0].outcome.llmCalls, 1); // модель викликали - це видно в обліку
});

Deno.test("збій finish не ламає відповідь користувачу", async () => {
  const f = fakeDeps({ failUsageFinish: true });
  const r = await makeHandler(() => f.deps)(req(ok));
  assertEquals(r.status, 200);
});

Deno.test("збій begin (БД лімітів недоступна): 500 без витоку деталей і БЕЗ виклику моделі", async () => {
  const f = fakeDeps({ failUsageBegin: true });
  const r = await makeHandler(() => f.deps)(req(ok));
  const t = await r.text();
  assertEquals(r.status, 500);
  assert(!t.includes("secret"), "витік деталей");
  assertEquals(f.llm.requests.length, 0);
});

// ---------------------------------------------------------------- помилки моделі

for (const [kind, expectedStatus, code] of [
  ["rate_limited", 429, "ai_rate_limited"],
  ["unavailable", 503, "ai_unavailable"],
  ["not_configured", 503, "ai_not_configured"],
  ["auth", 502, "ai_error"],
  ["bad_request", 502, "ai_error"],
  ["bad_response", 502, "ai_error"],
] as const) {
  Deno.test(`помилка моделі ${kind} -> HTTP ${expectedStatus} (${code}), нічого не зберігається`, async () => {
    const f = fakeDeps({ script: [new LlmError(kind, `Gemini ${kind}`, 429, "Google detail text")] });
    const r = await makeHandler(() => f.deps)(req(ok));
    assertEquals(r.status, expectedStatus);
    const j = await r.json();
    assertEquals(j.error.code, code);
    const raw = JSON.stringify(j);
    assert(!raw.includes("Gemini") && !raw.includes("Google detail"), "внутрішні деталі не віддаються клієнту");
    assertEquals(j.debug, undefined); // діагностичного блоку більше немає
    assertEquals(f.saved.length, 0);
    assertEquals(f.created.length, 0);
  });
}

Deno.test("429 моделі: retry_after_seconds і Retry-After; за замовчуванням 60; не більше 300", async () => {
  const a = await makeHandler(() => fakeDeps({ script: [new LlmError("rate_limited", "m", 429, "x", 53)] }).deps)(req(ok));
  assertEquals(a.headers.get("Retry-After"), "53");
  assertEquals((await a.json()).error.retry_after_seconds, 53);
  const b = await makeHandler(() => fakeDeps({ script: [new LlmError("rate_limited", "m", 429)] }).deps)(req(ok));
  assertEquals((await b.json()).error.retry_after_seconds, 60);
  const c = await makeHandler(() => fakeDeps({ script: [new LlmError("rate_limited", "m", 429, undefined, 9999)] }).deps)(req(ok));
  assertEquals((await c.json()).error.retry_after_seconds, 300);
});

Deno.test("збій БД -> 500 без витоку деталей", async () => {
  const r = await makeHandler(() => fakeDeps({ failDb: true }).deps)(req(ok));
  const t = await r.text();
  assertEquals(r.status, 500);
  assert(!t.includes("secret"), "витік деталей помилки");
});

// ---------------------------------------------------------------- CORS

Deno.test("CORS: за замовчуванням жодного origin не дозволено (нативному застосунку CORS не потрібен)", async () => {
  const r = await makeHandler(() => fakeDeps().deps)(req(ok, { origin: "https://evil.example" }));
  assertEquals(r.status, 200);
  assertEquals(r.headers.get("Access-Control-Allow-Origin"), null);
  assertEquals(r.headers.get("Vary"), "Origin");
});

Deno.test("CORS: дозволений origin отримує заголовки, чужий - ні, '*' не діє", async () => {
  const h = makeHandler(() => fakeDeps().deps, { allowedOrigins: ["https://app.example"] });
  const good = await h(req(ok, { origin: "https://app.example" }));
  assertEquals(good.headers.get("Access-Control-Allow-Origin"), "https://app.example");
  const bad = await h(req(ok, { origin: "https://evil.example" }));
  assertEquals(bad.headers.get("Access-Control-Allow-Origin"), null);
});

Deno.test("CORS preflight: 204; заголовки лише для дозволеного origin", async () => {
  const h = makeHandler(() => fakeDeps().deps, { allowedOrigins: ["https://app.example"] });
  const good = await h(req(null, { method: "OPTIONS", auth: null, origin: "https://app.example" }));
  assertEquals(good.status, 204);
  assertEquals(good.headers.get("Access-Control-Allow-Origin"), "https://app.example");
  assert((good.headers.get("Access-Control-Allow-Methods") ?? "").includes("POST"));
  const bad = await h(req(null, { method: "OPTIONS", auth: null, origin: "https://evil.example" }));
  assertEquals(bad.status, 204);
  assertEquals(bad.headers.get("Access-Control-Allow-Origin"), null);
});

Deno.test("CORS: помилки (401, 429) теж отримують CORS-заголовки для дозволеного origin", async () => {
  const h = makeHandler(
    () => fakeDeps({ usage: { usageId: null, allowed: false, retryAfterSeconds: 5 } }).deps,
    { allowedOrigins: ["https://app.example"] },
  );
  const r429 = await h(req(ok, { origin: "https://app.example" }));
  assertEquals(r429.status, 429);
  assertEquals(r429.headers.get("Access-Control-Allow-Origin"), "https://app.example");
  const r401 = await h(req(ok, { origin: "https://app.example", auth: null }));
  assertEquals(r401.status, 401);
  assertEquals(r401.headers.get("Access-Control-Allow-Origin"), "https://app.example");
});