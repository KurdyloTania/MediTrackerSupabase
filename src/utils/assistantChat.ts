// src/utils/assistantChat.ts
// Чиста логіка чату з асистентом (без React Native): її легко тестувати окремо.

export const MAX_MESSAGE_LENGTH = 2000;
/** Розмову старшу за цей час не відновлюємо - починаємо нову. */
export const FRESH_WINDOW_MS = 24 * 60 * 60 * 1000;

export const SUGGESTIONS = [
  'Що мені прийняти сьогодні?',
  'Чи є пропущені прийоми цього тижня?',
  'Як я дотримуюсь режиму?',
  'Які ліки я зараз приймаю?',
] as const;

export type ChatRole = 'user' | 'assistant';

export interface ToolCallInfo {
  name: string;
  args?: unknown;
}

export interface ChatMessage {
  id: string;
  role: ChatRole;
  content: string;
  created_at: string;
  tool_calls?: ToolCallInfo[] | null;
}

export type AssistantErrorCode =
  | 'rate_limited' // ліміт самої моделі (спільний для всіх)
  | 'user_rate_limited' // власний ліміт запитань користувача
  | 'unavailable'
  | 'not_configured'
  | 'network'
  | 'unauthorized'
  | 'invalid'
  | 'conversation_missing'
  | 'unknown';



export function getDeviceTimeZone(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (typeof tz === 'string' && tz.length > 0 && tz.length <= 64) return tz;
  } catch {
    /* Intl недоступний */
  }
  return 'Europe/Kyiv';
}

export function secondsLeft(untilMs: number, nowMs: number): number {
  return Math.max(0, Math.ceil((untilMs - nowMs) / 1000));
}

export function formatCountdown(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  if (s < 60) return `${s} с`;
  const m = Math.floor(s / 60);
  const rest = s % 60;
  return rest === 0 ? `${m} хв` : `${m} хв ${String(rest).padStart(2, '0')} с`;
}

/** Довгі очікування (добовий ліміт): "2 год 15 хв". До години - як formatCountdown. */
export function formatWait(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  if (s < 3600) return formatCountdown(s);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return m === 0 ? `${h} год` : `${h} год ${m} хв`;
}

export type UserLimit = 'minute' | 'day';



export function errorText(
  code: AssistantErrorCode,
  blockedSeconds = 0,
  limit?: UserLimit,
): string {
  switch (code) {
    case 'user_rate_limited':
      if (blockedSeconds <= 0) return 'Ліміт оновлено. Можна ставити запитання знову.';
      return limit === 'day'
        ? `Ви вичерпали добовий ліміт запитань до асистента. Спробуйте через ${formatWait(blockedSeconds)}.`
        : `Забагато запитань підряд. Повторіть через ${formatWait(blockedSeconds)}.`;
    case 'rate_limited':
      return blockedSeconds > 0
        ? `Асистент зараз перевантажений. Повторіть через ${formatCountdown(blockedSeconds)}.`
        : 'Асистент вільний. Можна повторити запит.';
    case 'unavailable':
      return 'Асистент тимчасово недоступний. Спробуйте пізніше.';
    case 'not_configured':
      return 'Асистент ще не налаштований.';
    case 'network':
      return "Немає зв'язку із сервером. Перевірте інтернет і спробуйте ще раз.";
    case 'unauthorized':
      return 'Сесія завершилась. Увійдіть у застосунок ще раз.';
    case 'invalid':
      return 'Не вдалося надіслати повідомлення. Перевірте текст і спробуйте ще раз.';
    case 'conversation_missing':
      return 'Цю розмову не знайдено. Надішліть повідомлення ще раз: розпочнеться нова розмова.';
    default:
      return 'Щось пішло не так. Спробуйте ще раз.';
  }
}

/** Відображає відповідь Edge Function з помилкою на код для інтерфейсу. */
export function classifyHttpError(
  status: number,
  body: unknown,
  retryAfterHeader?: string | null,
): { code: AssistantErrorCode; retryAfterSeconds?: number; limit?: UserLimit } {
  const err = (body as {
    error?: { code?: unknown; retry_after_seconds?: unknown; limit?: unknown };
  } | null)?.error;
  const serverCode = typeof err?.code === 'string' ? err.code : '';

  const fromBody = typeof err?.retry_after_seconds === 'number' ? err.retry_after_seconds : undefined;
  const headerNum = retryAfterHeader ? Number(retryAfterHeader) : NaN;
  const retry = fromBody ?? (Number.isFinite(headerNum) && headerNum > 0 ? headerNum : undefined);

  // власний ліміт користувача (окремо від ліміту моделі)
  if (serverCode === 'user_rate_limited') {
    return {
      code: 'user_rate_limited',
      retryAfterSeconds: retry,
      limit: err?.limit === 'day' ? 'day' : 'minute',
    };
  }
  if (serverCode === 'ai_rate_limited' || status === 429) return { code: 'rate_limited', retryAfterSeconds: retry };
  if (serverCode === 'ai_unavailable') return { code: 'unavailable' };
  if (serverCode === 'ai_not_configured') return { code: 'not_configured' };
  if (serverCode === 'not_found' && status === 404) return { code: 'conversation_missing' };
  if (status === 401 || serverCode === 'unauthorized') return { code: 'unauthorized' };
  if (status === 400 || status === 413) return { code: 'invalid' };
  if (status >= 500) return { code: 'unavailable' };
  return { code: 'unknown' };
}

// ───────────────────────────── відображення ─────────────────────────────

export function canSend(args: { text: string; sending: boolean; blockedSeconds: number }): boolean {
  const t = args.text.trim();
  return t.length > 0 && t.length <= MAX_MESSAGE_LENGTH && !args.sending && args.blockedSeconds === 0;
}

const TOOL_LABELS: Record<string, string> = {
  get_medications: 'список ліків',
  get_schedule: 'розклад',
  get_dose_logs: 'історія прийомів',
  get_statistics: 'статистика',
};

/** "Використано: розклад, статистика" - з яких даних зроблено відповідь. */
export function usedDataLabel(toolCalls: ToolCallInfo[] | null | undefined): string | null {
  if (!Array.isArray(toolCalls)) return null;
  const labels: string[] = [];
  for (const c of toolCalls) {
    const label = c && typeof c.name === 'string' ? TOOL_LABELS[c.name] : undefined;
    if (label && !labels.includes(label)) labels.push(label);
  }
  return labels.length ? `Використано: ${labels.join(', ')}` : null;
}

/**
 * Екран показує звичайний текст, а не Markdown. Промпт просить модель не користуватись
 * Markdown, але це друга лінія захисту: прибираємо зірочки, решітки, блоки коду.
 */
export function stripMarkdown(text: string): string {
  return text
    .replace(/\r\n/g, '\n')
    .replace(/```[a-zA-Z]*\n?/g, '')
    .replace(/^\s{0,3}#{1,6}\s*/gm, '')
    .replace(/\*\*(.+?)\*\*/g, '$1')
    .replace(/__(.+?)__/g, '$1')
    .replace(/^\s*[*-]\s+/gm, '• ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}


export type TextBlock =
  | { type: 'p'; text: string }
  | { type: 'ul'; items: string[] };

/** Розбиває відповідь на абзаци та марковані списки (рядки, що починаються з "• "). */
export function parseAssistantText(raw: string): TextBlock[] {
  const text = stripMarkdown(raw);
  const blocks: TextBlock[] = [];
  let para: string[] = [];
  let list: string[] = [];

  const flushPara = () => {
    if (para.length) blocks.push({ type: 'p', text: para.join('\n') });
    para = [];
  };
  const flushList = () => {
    if (list.length) blocks.push({ type: 'ul', items: list });
    list = [];
  };

  for (const line of text.split('\n')) {
    const t = line.trim();
    if (t === '') {
      flushPara();
      flushList();
    } else if (t.startsWith('• ')) {
      flushPara();
      list.push(t.slice(2).trim());
    } else {
      flushList();
      para.push(t);
    }
  }
  flushPara();
  flushList();
  return blocks;
}

export interface TextSegment {
  text: string;
  strong: boolean;
}

// час (21:00) і відсотки (86%, 33,3 %) - те, що користувач шукає поглядом
const HIGHLIGHT_RE = /(\b\d{1,2}:\d{2}\b|\b\d+(?:[.,]\d+)?\s?%)/g;

/** Ділить рядок на звичайні й виділені (час, відсотки) фрагменти. */
export function highlightSegments(text: string): TextSegment[] {
  const out: TextSegment[] = [];
  let last = 0;
  for (const m of text.matchAll(HIGHLIGHT_RE)) {
    const i = m.index ?? 0;
    if (i > last) out.push({ text: text.slice(last, i), strong: false });
    out.push({ text: m[0], strong: true });
    last = i + m[0].length;
  }
  if (last < text.length) out.push({ text: text.slice(last), strong: false });
  return out.length ? out : [{ text, strong: false }];
}

let localCounter = 0;
export function makeLocalMessage(role: ChatRole, content: string): ChatMessage {
  localCounter += 1;
  return { id: `local-${Date.now()}-${localCounter}`, role, content, created_at: new Date().toISOString() };
}