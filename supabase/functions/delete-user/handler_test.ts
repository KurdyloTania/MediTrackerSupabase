// Запуск: deno test --config deno.json
import { type Deps, makeHandler } from "./handler.ts";
import { assert, assertEquals } from "./testing.ts";

const ME = "11111111-1111-1111-1111-111111111111";
const OTHER = "22222222-2222-2222-2222-222222222222";

function fake(opts: { user?: { id: string } | null; failDelete?: boolean; failAuth?: boolean } = {}) {
  const deleted: string[] = [];
  const deps: Deps = {
    authenticate: () => {
      if (opts.failAuth) return Promise.reject(new Error("auth secret details"));
      return Promise.resolve(opts.user === undefined ? { id: ME } : opts.user);
    },
    deleteUser: (id) => {
      if (opts.failDelete) return Promise.reject(new Error("db secret details"));
      deleted.push(id);
      return Promise.resolve();
    },
  };
  return { deps, deleted };
}

const post = (body?: unknown, auth: string | null = "Bearer tok") =>
  new Request("http://x/delete-user", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(auth ? { Authorization: auth } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });

Deno.test("успіх: видаляється саме автентифікований користувач, відповідь {success:true}", async () => {
  const f = fake();
  const r = await makeHandler(() => f.deps)(post());
  assertEquals(r.status, 200);
  assertEquals(await r.json(), { success: true });
  assertEquals(f.deleted, [ME]);
});

Deno.test("безпека: user_id у тілі запиту ігнорується - видалити чужий акаунт неможливо", async () => {
  const f = fake();
  await makeHandler(() => f.deps)(post({ user_id: OTHER, id: OTHER, userId: OTHER }));
  assertEquals(f.deleted, [ME]);
});

Deno.test("без Authorization -> 401, нічого не видаляється", async () => {
  const f = fake();
  const r = await makeHandler(() => f.deps)(post(undefined, null));
  assertEquals(r.status, 401);
  assertEquals(f.deleted.length, 0);
});

Deno.test("недійсний токен -> 401, нічого не видаляється", async () => {
  const f = fake({ user: null });
  const r = await makeHandler(() => f.deps)(post());
  assertEquals(r.status, 401);
  assertEquals(f.deleted.length, 0);
});

Deno.test("не-POST методи -> 405, нічого не видаляється", async () => {
  for (const method of ["GET", "DELETE", "PUT", "OPTIONS"]) {
    const f = fake();
    const r = await makeHandler(() => f.deps)(new Request("http://x/", { method, headers: { Authorization: "Bearer t" } }));
    assertEquals(r.status, 405, method);
    assertEquals(f.deleted.length, 0);
  }
});

Deno.test("збій видалення -> 500 без витоку деталей", async () => {
  const f = fake({ failDelete: true });
  const r = await makeHandler(() => f.deps)(post());
  const t = await r.text();
  assertEquals(r.status, 500);
  assert(!t.includes("secret"), "витік деталей помилки");
});

Deno.test("збій перевірки токена -> 500 без витоку деталей, нічого не видаляється", async () => {
  const f = fake({ failAuth: true });
  const r = await makeHandler(() => f.deps)(post());
  const t = await r.text();
  assertEquals(r.status, 500);
  assert(!t.includes("secret"));
  assertEquals(f.deleted.length, 0);
});