import { parseAllowedOrigins, withCors } from "./http.ts";
import { parseIntEnv } from "./config.ts";
import { assertEquals } from "../testing.ts";

Deno.test("parseAllowedOrigins: список, пробіли, порожні елементи; '*' відкидається", () => {
  assertEquals(parseAllowedOrigins(undefined), []);
  assertEquals(parseAllowedOrigins(""), []);
  assertEquals(parseAllowedOrigins(" https://a.example , https://b.example ,, "), ["https://a.example", "https://b.example"]);
  assertEquals(parseAllowedOrigins("*"), []);
  assertEquals(parseAllowedOrigins("https://a.example,*"), ["https://a.example"]);
});

Deno.test("withCors: без Origin заголовків немає, Vary є", () => {
  const r = withCors(new Response("x"), null, ["https://a.example"]);
  assertEquals(r.headers.get("Access-Control-Allow-Origin"), null);
  assertEquals(r.headers.get("Vary"), "Origin");
});

Deno.test("parseIntEnv: коректні значення, межі, сміття -> значення за замовчуванням", () => {
  assertEquals(parseIntEnv(undefined, 4, 1, 100), 4);
  assertEquals(parseIntEnv("", 4, 1, 100), 4);
  assertEquals(parseIntEnv("10", 4, 1, 100), 10);
  assertEquals(parseIntEnv(" 7 ", 4, 1, 100), 7);
  assertEquals(parseIntEnv("0", 4, 1, 100), 4);
  assertEquals(parseIntEnv("101", 4, 1, 100), 4);
  assertEquals(parseIntEnv("abc", 4, 1, 100), 4);
  assertEquals(parseIntEnv("2.5", 4, 1, 100), 4);
  assertEquals(parseIntEnv("-3", 4, 1, 100), 4);
});