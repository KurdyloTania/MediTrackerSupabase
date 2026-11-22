// Жива перевірка лімітів на користувача (етап 6.2).
//
// Запуск з кореня проєкту (Node 18+):
//   node scripts/smoke-test-limits.mjs your@email.com
// Пароль запитає скрипт (не потрапляє в історію команд) або змінна AI_TEST_PASSWORD.
//
// Надсилає запитання ПІДРЯД. За замовчуванням (4 на хвилину) очікується:
//   запити 1-4 -> HTTP 200, запити 5-6 -> HTTP 429 з кодом user_rate_limited і часом очікування.
// Потім скрипт чекає вказаний час і перевіряє, що доступ відновився (HTTP 200).
// УВАГА: перші запити реально викликають Gemini; тестуйте на вигаданих даних.
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";

const env = Object.fromEntries(
  readFileSync(".env", "utf8").split(/\r?\n/)
    .filter((l) => l.includes("=") && !l.trim().startsWith("#"))
    .map((l) => [l.slice(0, l.indexOf("=")).trim(), l.slice(l.indexOf("=") + 1).trim()]),
);
const url = env.EXPO_PUBLIC_SUPABASE_URL;
const anon = env.EXPO_PUBLIC_SUPABASE_ANON_KEY;
const email = process.argv[2];
const EXPECTED_LIMIT = Number(process.env.AI_EXPECTED_PER_MINUTE ?? 4);
if (!url || !anon || !email) {
  console.error("Використання: node scripts/smoke-test-limits.mjs email");
  process.exit(1);
}

function askPassword(prompt) {
  if (process.env.AI_TEST_PASSWORD) return Promise.resolve(process.env.AI_TEST_PASSWORD);
  return new Promise((resolve) => {
    process.stdout.write(prompt);
    const stdin = process.stdin;
    stdin.setRawMode?.(true); stdin.resume(); stdin.setEncoding("utf8");
    let buf = "";
    const onData = (ch) => {
      if (ch === "\r" || ch === "\n") {
        stdin.setRawMode?.(false); stdin.pause(); stdin.off("data", onData);
        process.stdout.write("\n"); resolve(buf);
      } else if (ch === "\u0003") process.exit(1);
      else if (ch === "\u007f" || ch === "\b") buf = buf.slice(0, -1);
      else buf += ch;
    };
    stdin.on("data", onData);
  });
}

const password = await askPassword("Пароль: ");
const supabase = createClient(url, anon);
const { data: auth, error } = await supabase.auth.signInWithPassword({ email, password });
if (error) { console.error("Вхід не вдався:", error.message); process.exit(1); }
const token = auth.session.access_token;
const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || "Europe/Kyiv";
console.log(`Користувач увійшов. Очікуваний ліміт: ${EXPECTED_LIMIT} запитань за хвилину\n`);

async function ask(n) {
  const t0 = Date.now();
  const r = await fetch(`${url}/functions/v1/ai-assistant`, {
    method: "POST",
    headers: { "Content-Type": "application/json", apikey: anon, Authorization: `Bearer ${token}` },
    body: JSON.stringify({ message: `Тест ліміту, запит ${n}. Відповідай одним словом.`, timezone }),
  });
  const ms = Date.now() - t0;
  let j = null; try { j = await r.json(); } catch { /* не JSON */ }
  const code = j?.error?.code ?? "";
  const extra = j?.error ? ` ${code} limit=${j.error.limit ?? "-"} retry=${j.error.retry_after_seconds ?? "-"}с` : "";
  console.log(`запит ${n}: HTTP ${r.status}${extra}  (${ms} мс)`);
  return { status: r.status, code, retry: j?.error?.retry_after_seconds };
}

const results = [];
for (let i = 1; i <= EXPECTED_LIMIT + 2; i++) results.push(await ask(i));

const okCount = results.filter((r) => r.status === 200).length;
const limited = results.filter((r) => r.status === 429 && r.code === "user_rate_limited");
console.log(`\nУспішних: ${okCount} (очікувалось ${EXPECTED_LIMIT}); заблокованих лімітом: ${limited.length} (очікувалось 2)`);
const modelLimited = results.filter((r) => r.status === 429 && r.code === "ai_rate_limited").length;
if (modelLimited) console.log(`Увага: ${modelLimited} відповіді - ліміт самої МОДЕЛІ (ai_rate_limited), а не користувача. Спробуйте за хвилину.`);

if (limited.length) {
  const wait = (limited[0].retry ?? 60) + 2;
  console.log(`\nЧекаю ${wait} с, щоб перевірити відновлення...`);
  await new Promise((r) => setTimeout(r, wait * 1000));
  const again = await ask(EXPECTED_LIMIT + 3);
  console.log(again.status === 200 ? "Доступ відновився: ✅" : "Доступ НЕ відновився: ❌");
}
console.log("\nПерегляньте облік у Supabase -> SQL Editor:");
console.log("select status, llm_calls, tool_calls, duration_ms, model, created_at from ai_usage order by id desc limit 10;");
process.exit(0);