// Мінімальні утиліти для тестів (без зовнішніх залежностей).
export function assertEquals(actual: unknown, expected: unknown, msg = ""): void {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${msg ? msg + "\n" : ""}Очікувалось: ${e}\nОтримано:   ${a}`);
}
export function assert(cond: unknown, msg = "assert failed"): asserts cond {
  if (!cond) throw new Error(msg);
}