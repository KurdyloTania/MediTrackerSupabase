// Спільні HTTP-хелпери для Edge Function.

const ALLOW_HEADERS = "authorization, x-client-info, apikey, content-type";
const ALLOW_METHODS = "POST, OPTIONS";

export function jsonResponse(
  body: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json", ...extraHeaders },
  });
}

export function errorResponse(status: number, code: string, message: string): Response {
  return jsonResponse({ error: { code, message } }, status);
}

/** "https://a.example, https://b.example" -> ["https://a.example", "https://b.example"] */
export function parseAllowedOrigins(raw: string | undefined): string[] {
  return (raw ?? "").split(",").map((s) => s.trim()).filter((s) => s !== "" && s !== "*");
}

/**
 * CORS лише для явно дозволених origin (секрет AI_ALLOWED_ORIGINS).
 * Нативний застосунок заголовка Origin не надсилає і CORS не потребує, тому за
 * замовчуванням браузерним сайтам доступ закритий. Символ "*" навмисно не підтримується.
 */
export function withCors(res: Response, origin: string | null, allowed: readonly string[]): Response {
  res.headers.set("Vary", "Origin");
  if (origin && allowed.includes(origin)) {
    res.headers.set("Access-Control-Allow-Origin", origin);
    res.headers.set("Access-Control-Allow-Headers", ALLOW_HEADERS);
    res.headers.set("Access-Control-Allow-Methods", ALLOW_METHODS);
  }
  return res;
}