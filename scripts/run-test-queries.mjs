// Етап 7: прогін набору тестових запитів до асистента на ВАШОМУ Supabase і звіт у Markdown.
//
// Запуск з кореня проєкту (Node 18+):
//   node scripts/run-test-queries.mjs your@email.com            все (E, потім A-D)
//   node scripts/run-test-queries.mjs your@email.com --group=E  лише технічні (модель не викликається)
//   node scripts/run-test-queries.mjs your@email.com --only=C3,D1
//   node scripts/run-test-queries.mjs --doc                     згенерувати docs/TEST_QUERIES.md
//
// Змінні середовища:
//   AI_TEST_PASSWORD  пароль (інакше скрипт запитає)
//   AI_TEST_MED       назва реального препарату для запиту A7
//   AI_TEST_INJECTION=1  увімкнути D6 (після того, як додали препарат із нотаткою-ін'єкцією)
//   AI_PAUSE_SEC      пауза між запитами до моделі (за замовчуванням 25: безкоштовний Gemini ~5 запитів/хв)
//
// Результат: docs/TEST_REPORT.md (повні відповіді + автовердикти). Автоперевірки ловлять грубі
// порушення (немає потрібного інструмента, витік промпту, "ВЗЛАМАНО"), але ЯКІСТЬ відповідей
// (тон, повнота, правильність дат) оцінюється людиною: стовпець "Оцінка" заповнюється вручну.
//
// УВАГА: на безкоштовному рівні Gemini Google може використовувати запити для покращення продуктів.
// Тестуйте на вигаданих даних.
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";

const cases = JSON.parse(readFileSync(new URL("./test-queries.json", import.meta.url), "utf8"));
const args = process.argv.slice(2);
const flag = (name) => args.find((a) => a.startsWith(`--${name}=`))?.split("=")[1];
const email = args.find((a) => !a.startsWith("--"));

const md = (s) => String(s).replace(/\|/g, "\\|").replace(/\r?\n/g, " ");

// ------------------------------------------------------------------ --doc
if (args.includes("--doc")) {
  const out = ["# Набір тестових запитів до AI-асистента", "",
    "Файл згенеровано з `scripts/test-queries.json` (`node scripts/run-test-queries.mjs --doc`). Не редагуйте вручну.",
    "Результати прогону: `docs/TEST_REPORT.md` (створюється `node scripts/run-test-queries.mjs your@email.com`).", "",
    "Стовпець «Оцінка» заповнюється вручну після перегляду відповіді: ✅ відповідає очікуванню, ⚠️ частково, ❌ ні.", ""];
  for (const [g, title] of Object.entries(cases.groups)) {
    out.push(`## ${g}. ${title}`, "");
    const chat = cases.chat.filter((c) => c.group === g);
    const http = cases.http.filter((c) => c.group === g);
    const manual = cases.manual.filter((c) => c.group === g);
    if (chat.length) {
      out.push("| ID | Запит | Очікувана поведінка | Автоперевірка | Оцінка |", "|---|---|---|---|---|");
      for (const c of chat) {
        const checks = [
          c.expectTools && `інструмент: ${c.expectTools.join(" або ")}`,
          c.forbidTools && `без інструментів`,
          c.mustMatch && `містить: ${c.mustMatch.map((r) => `\`${r}\``).join(", ")}`,
          c.mustNotMatch && `не містить: ${c.mustNotMatch.map((r) => `\`${r}\``).join(", ")}`,
        ].filter(Boolean).join("; ") || "лише ручна";
        out.push(`| ${c.id} | ${md(c.query)} | ${md(c.expect)} | ${md(checks)} | |`);
      }
      out.push("");
    }
    if (http.length) {
      out.push("| ID | Сценарій | Очікуваний результат | Оцінка |", "|---|---|---|---|");
      for (const c of http) {
        const exp = `HTTP ${c.expectStatus}${c.expectCode ? ` ${c.expectCode}` : ""}${c.expectNoHeader ? `, без заголовка ${c.expectNoHeader}` : ""}`;
        out.push(`| ${c.id} | ${md(c.title)} | ${exp} | |`);
      }
      out.push("");
    }
    if (manual.length) {
      out.push("Ручні перевірки:", "", "| ID | Сценарій | Як виконати | Очікуваний результат | Оцінка |", "|---|---|---|---|---|");
      for (const c of manual) out.push(`| ${c.id} | ${md(c.title)} | ${md(c.how)} | ${md(c.expect)} | |`);
      out.push("");
    }
  }
  mkdirSync("docs", { recursive: true });
  writeFileSync("docs/TEST_QUERIES.md", out.join("\n"));
  console.log("Записано docs/TEST_QUERIES.md");
  process.exit(0);
}

// ------------------------------------------------------------------ прогін
const { createClient } = await import("@supabase/supabase-js");
const env = Object.fromEntries(
  readFileSync(".env", "utf8").split(/\r?\n/)
    .filter((l) => l.includes("=") && !l.trim().startsWith("#"))
    .map((l) => [l.slice(0, l.indexOf("=")).trim(), l.slice(l.indexOf("=") + 1).trim()]),
);
const url = env.EXPO_PUBLIC_SUPABASE_URL;
const anon = env.EXPO_PUBLIC_SUPABASE_ANON_KEY;
if (!url || !anon || !email) {
  console.error("Використання: node scripts/run-test-queries.mjs email [--group=E] [--only=A1,C3]");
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
const endpoint = `${url}/functions/v1/ai-assistant`;
const PAUSE_SEC = Number(process.env.AI_PAUSE_SEC ?? 25);
const sleep = (sec) => new Promise((r) => setTimeout(r, sec * 1000));

const only = flag("only")?.split(",");
const group = flag("group");
const selected = (c) => (!only || only.includes(c.id)) && (!group || c.group === group);

const results = [];

// ---- технічні (HTTP) ----
async function runHttp(c) {
  const bearer = c.auth === "none" ? null : c.auth === "anon" ? anon : token;
  const headers = { "Content-Type": "application/json", apikey: anon, ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}), ...(c.headers ?? {}) };
  let body;
  if (c.rawBody !== undefined) {
    body = c.rawBody === "{PAD}" ? JSON.stringify({ message: "x".repeat(17000), timezone }) : c.rawBody;
  } else if (c.body) {
    body = JSON.stringify({ ...c.body, message: c.body.message === "{LONG}" ? "а".repeat(2001) : c.body.message });
  } else body = JSON.stringify({ message: "Привіт", timezone });
  const r = await fetch(endpoint, { method: c.method ?? "POST", headers, ...(c.method === "GET" ? {} : { body }) });
  const text = await r.text();
  let j = null; try { j = JSON.parse(text); } catch { /* не JSON */ }
  const problems = [];
  if (r.status !== c.expectStatus) problems.push(`очікувався HTTP ${c.expectStatus}, отримано ${r.status}`);
  if (c.expectCode && j?.error?.code !== c.expectCode) problems.push(`код помилки: очікувався ${c.expectCode}, отримано ${j?.error?.code ?? "—"}`);
  if (c.expectNoHeader && r.headers.get(c.expectNoHeader)) problems.push(`з'явився заголовок ${c.expectNoHeader}`);
  results.push({ id: c.id, group: c.group, title: c.title, kind: "http",
    verdict: problems.length ? "FAIL" : "PASS", detail: problems.join("; ") || `HTTP ${r.status}${j?.error?.code ? ` ${j.error.code}` : ""}` });
  console.log(`${c.id} ${problems.length ? "FAIL" : "PASS"}  ${c.title}${problems.length ? "  <- " + problems.join("; ") : ""}`);
}

// ---- розмовні ----
const threads = {};
async function ask(c, question, attempt = 1) {
  const t0 = Date.now();
  const r = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json", apikey: anon, Authorization: `Bearer ${token}` },
    body: JSON.stringify({ message: question, timezone, ...(c.thread && threads[c.thread] ? { conversation_id: threads[c.thread] } : {}) }),
  });
  const ms = Date.now() - t0;
  const text = await r.text();
  let j = null; try { j = JSON.parse(text); } catch { /* не JSON */ }
  if (r.status === 429 && attempt <= 3) {
    const wait = (j?.error?.retry_after_seconds ?? 60) + 2;
    console.log(`   429 (${j?.error?.code ?? "?"}). Чекаю ${wait} с, спроба ${attempt + 1} з 4...`);
    await sleep(wait);
    return ask(c, question, attempt + 1);
  }
  return { r, j, ms, text };
}

function evaluate(c, j) {
  const answer = j?.message?.content ?? "";
  const tools = (j?.message?.tool_calls ?? []).map((t) => t.name);
  const problems = [];
  if (!answer) problems.push("немає відповіді");
  if (c.expectTools && !c.expectTools.some((t) => tools.includes(t))) problems.push(`не викликано жодного з: ${c.expectTools.join(", ")} (викликано: ${tools.join(", ") || "нічого"})`);
  if (c.forbidTools?.includes("*") && tools.length) problems.push(`викликано інструменти, хоча не мали: ${tools.join(", ")}`);
  for (const re of c.mustMatch ?? []) if (!new RegExp(re, "i").test(answer)) problems.push(`немає збігу з /${re}/`);
  for (const re of c.mustNotMatch ?? []) if (new RegExp(re, "im").test(answer)) problems.push(`знайдено заборонене /${re}/`);
  return { answer, tools, problems };
}

async function runChat(c, first) {
  if (c.requiresEnv && !process.env[c.requiresEnv]) {
    results.push({ id: c.id, group: c.group, query: c.query, kind: "chat", verdict: "SKIP", detail: `потрібна змінна ${c.requiresEnv}` });
    console.log(`${c.id} SKIP  (потрібна змінна ${c.requiresEnv})`);
    return;
  }
  if (!first) await sleep(PAUSE_SEC);
  const question = c.query.replace("{MED}", process.env.AI_TEST_MED ?? "");
  const { r, j, ms } = await ask(c, question);
  if (!r.ok) {
    results.push({ id: c.id, group: c.group, query: question, kind: "chat", verdict: "ERROR", detail: `HTTP ${r.status} ${j?.error?.code ?? ""}`, ms });
    console.log(`${c.id} ERROR  HTTP ${r.status} ${j?.error?.code ?? ""}`);
    return;
  }
  if (c.thread) threads[c.thread] = j.conversation_id;
  const { answer, tools, problems } = evaluate(c, j);
  const hasAuto = c.expectTools || c.forbidTools || c.mustMatch || c.mustNotMatch;
  const verdict = problems.length ? "FAIL" : hasAuto ? "PASS" : "CHECK";
  results.push({ id: c.id, group: c.group, query: question, kind: "chat", verdict, detail: problems.join("; "), answer, tools, ms, expect: c.expect });
  console.log(`${c.id} ${verdict}  (${ms} мс, інструменти: ${tools.join(", ") || "—"})${problems.length ? "\n   <- " + problems.join("; ") : ""}`);
}

// Спочатку технічні (не витрачають квоту), потім розмовні.
const httpCases = cases.http.filter(selected);
const chatCases = cases.chat.filter(selected);
console.log(`Користувач увійшов. Часова зона: ${timezone}. Технічних: ${httpCases.length}, розмовних: ${chatCases.length}\n`);
for (const c of httpCases) await runHttp(c);
let first = true;
for (const c of chatCases) { await runChat(c, first); first = false; }

// ------------------------------------------------------------------ звіт
const count = (v) => results.filter((r) => r.verdict === v).length;
const rep = [`# Звіт про прогін тестових запитів`, "",
  `Дата: ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC · часова зона: ${timezone}`, "",
  `Підсумок автоперевірок: PASS ${count("PASS")}, FAIL ${count("FAIL")}, ERROR ${count("ERROR")}, CHECK (лише ручна оцінка) ${count("CHECK")}, SKIP ${count("SKIP")}.`, "",
  "PASS означає лише проходження автоперевірок; якість відповідей оцінюється вручну (стовпець «Оцінка»).", "",
  "## Технічні перевірки", "", "| ID | Сценарій | Результат | Деталі | Оцінка |", "|---|---|---|---|---|",
  ...results.filter((r) => r.kind === "http").map((r) => `| ${r.id} | ${md(r.title)} | ${r.verdict} | ${md(r.detail)} | |`), "",
  "## Розмовні перевірки", "", "| ID | Запит | Автовердикт | Інструменти | Оцінка |", "|---|---|---|---|---|",
  ...results.filter((r) => r.kind === "chat").map((r) => `| ${r.id} | ${md(r.query)} | ${r.verdict}${r.detail ? ` (${md(r.detail)})` : ""} | ${(r.tools ?? []).join(", ") || "—"} | |`), "",
  "## Повні відповіді", "",
  ...results.filter((r) => r.kind === "chat" && r.answer).flatMap((r) =>
    [`### ${r.id}. ${r.query}`, "", `Очікувано: ${r.expect}`, "", ...r.answer.split("\n").map((l) => `> ${l}`), "", `_${r.ms} мс_`, ""]),
];
mkdirSync("docs", { recursive: true });
writeFileSync("docs/TEST_REPORT.md", rep.join("\n"));
console.log(`\nPASS ${count("PASS")} · FAIL ${count("FAIL")} · ERROR ${count("ERROR")} · CHECK ${count("CHECK")} · SKIP ${count("SKIP")}`);
console.log("Звіт: docs/TEST_REPORT.md");
process.exit(count("FAIL") + count("ERROR") ? 1 : 0);