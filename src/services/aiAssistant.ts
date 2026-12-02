// src/services/aiAssistant.ts
// Зв'язок застосунку з Edge Function `ai-assistant` і з таблицями історії чату.
// Ключ Gemini тут не потрібен і не з'являється: його знає лише сервер.

import Constants from 'expo-constants';
import { supabase } from '../lib/supabase';
import {
  AssistantErrorCode, ChatMessage, FRESH_WINDOW_MS, UserLimit, classifyHttpError, getDeviceTimeZone,
} from '../utils/assistantChat';

const SUPABASE_URL = Constants.expoConfig?.extra?.supabaseUrl as string | undefined;
const SUPABASE_ANON_KEY = Constants.expoConfig?.extra?.supabaseAnonKey as string | undefined;

/** Сервер чекає на модель до ~30 с на виклик; даємо запас на інструменти. */
const REQUEST_TIMEOUT_MS = 70_000;
const HISTORY_LIMIT = 200;

export class AssistantError extends Error {
  readonly code: AssistantErrorCode;
  readonly retryAfterSeconds?: number;
  /** Для user_rate_limited: який саме ліміт вичерпано (за хвилину чи за добу). */
  readonly limit?: UserLimit;

  constructor(code: AssistantErrorCode, retryAfterSeconds?: number, limit?: UserLimit) {
    super(code);
    this.name = 'AssistantError';
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
    this.limit = limit;
  }
}

export interface SendResult {
  conversationId: string;
  message: ChatMessage;
}

/** Надсилає питання; сервер сам додає історію розмови, викликає Gemini й зберігає пару повідомлень. */
export async function sendAssistantMessage(
  message: string,
  conversationId: string | null,
): Promise<SendResult> {
  if (!SUPABASE_URL || !SUPABASE_ANON_KEY) throw new AssistantError('not_configured');

  const { data, error } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (error || !token) throw new AssistantError('unauthorized');

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  let res: Response;
  try {
    res = await fetch(`${SUPABASE_URL}/functions/v1/ai-assistant`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        message,
        timezone: getDeviceTimeZone(),
        ...(conversationId ? { conversation_id: conversationId } : {}),
      }),
      signal: controller.signal,
    });
  } catch {
    throw new AssistantError('network');
  } finally {
    clearTimeout(timer);
  }

  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    /* тіло не JSON */
  }

  const ok = body as { conversation_id?: string; message?: ChatMessage } | null;
  if (res.ok && ok?.conversation_id && ok.message) {
    return { conversationId: ok.conversation_id, message: ok.message };
  }
  const { code, retryAfterSeconds, limit } = classifyHttpError(
    res.status, body, res.headers.get('Retry-After'),
  );
  throw new AssistantError(code, retryAfterSeconds, limit);
}

export interface LoadedConversation {
  conversationId: string | null;
  messages: ChatMessage[];
}

/**
 * Відновлює останню розмову, якщо вона свіжа (оновлювалась за останню добу).
 * Читання йде напряму з БД під правилами RLS: користувач бачить лише власні рядки.
 */
export async function loadLatestConversation(): Promise<LoadedConversation> {
  const empty: LoadedConversation = { conversationId: null, messages: [] };

  const { data: conv, error: convError } = await supabase
    .from('ai_conversations')
    .select('id, updated_at')
    .order('updated_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (convError) throw new AssistantError('unknown');
  if (!conv) return empty;

  const age = Date.now() - new Date(conv.updated_at as string).getTime();
  if (!(age < FRESH_WINDOW_MS)) return empty;

  const { data: rows, error: msgError } = await supabase
    .from('ai_messages')
    .select('id, role, content, created_at, tool_calls')
    .eq('conversation_id', conv.id as string)
    .order('created_at', { ascending: true })
    .limit(HISTORY_LIMIT);
  if (msgError) throw new AssistantError('unknown');

  return { conversationId: conv.id as string, messages: (rows ?? []) as ChatMessage[] };
}

/** Видаляє всю історію чатів користувача (повідомлення зникають каскадом). */
export async function deleteAllConversations(): Promise<void> {
  const { error } = await supabase.from('ai_conversations').delete().not('id', 'is', null);
  if (error) throw new AssistantError('unknown');
}