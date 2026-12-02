// Видалення власного акаунта. Логіка відокремлена від Supabase, щоб її можна було тестувати.
//
// Безпека:
//   * користувача визначаємо ЛИШЕ за перевіреним JWT: тіло запиту ігнорується повністю,
//     тому видалити чужий акаунт неможливо;
//   * видалення робить службовий ключ (service role), який є тільки на сервері;
//   * разом з акаунтом каскадно видаляються профіль, ліки, записи прийомів, історія чатів
//     асистента та облік використання (ON DELETE CASCADE на auth.users).

export interface Deps {
  /** Повертає користувача за перевіреним JWT або null. */
  authenticate(): Promise<{ id: string } | null>;
  /** Видаляє акаунт у auth.users (service role). */
  deleteUser(userId: string): Promise<void>;
}

export type DepsFactory = (accessToken: string) => Deps;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

export function makeHandler(createDeps: DepsFactory) {
  return async (req: Request): Promise<Response> => {
    if (req.method !== "POST") return json(405, { error: "Method not allowed" });

    const match = /^Bearer\s+(.+)$/i.exec(req.headers.get("Authorization") ?? "");
    if (!match) return json(401, { error: "Unauthorized" });
    const deps = createDeps(match[1]);

    try {
      const user = await deps.authenticate();
      if (!user) return json(401, { error: "Unauthorized" });

      await deps.deleteUser(user.id);
      return json(200, { success: true });
    } catch (err) {
      // Лише тип помилки: без повідомлень, які можуть містити дані користувача.
      console.error("delete-user error:", err instanceof Error ? err.name : "unknown");
      return json(500, { error: "Не вдалося видалити акаунт. Спробуйте пізніше." });
    }
  };
}