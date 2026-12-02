// Точка входу Edge Function `delete-user`.
// Раніше функція викликала auth.admin.deleteUser через клієнт з ПУБЛІЧНИМ (anon) ключем,
// якому Supabase забороняє адмін-операції, тож акаунт не видалявся. Тепер видалення
// виконує клієнт зі службовим ключем, а особу користувача підтверджує його JWT.
// deno-lint-ignore-file no-import-prefix
import { createClient } from "npm:@supabase/supabase-js@2";
import { type Deps, makeHandler } from "./handler.ts";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SUPABASE_ANON_KEY = Deno.env.get("SUPABASE_ANON_KEY")!;
const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;

const admin = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
  auth: { persistSession: false, autoRefreshToken: false },
});

function createDeps(accessToken: string): Deps {
  const userClient = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    global: { headers: { Authorization: `Bearer ${accessToken}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return {
    async authenticate() {
      const { data, error } = await userClient.auth.getUser(accessToken);
      if (error || !data.user) return null;
      return { id: data.user.id };
    },
    async deleteUser(userId) {
      const { error } = await admin.auth.admin.deleteUser(userId);
      if (error) throw error;
    },
  };
}

Deno.serve(makeHandler(createDeps));