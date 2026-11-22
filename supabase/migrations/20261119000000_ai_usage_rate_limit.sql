-- =========================================================
-- ЕТАП 6.1: облік використання асистента і ліміти на користувача
--
--   ai_usage            - по рядку на кожне запитання до асистента (без тексту й медичних даних)
--   ai_usage_begin()    - атомарно: перевіряє ліміти і реєструє запит
--   ai_usage_finish()   - дописує результат (статус, кількість викликів, тривалість)
--
-- Навіщо:
--   * один користувач не може вичерпати спільну квоту Gemini (на безкоштовному рівні вона мала);
--   * метрики для звіту: затримка, частка помилок, кількість викликів інструментів.
--
-- Доступ: ЛИШЕ service_role (Edge Function). Користувачі таблицю не бачать і функції не викликають.
-- Скрипт ідемпотентний.
-- =========================================================

CREATE TABLE IF NOT EXISTS public.ai_usage (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id      UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  status       TEXT NOT NULL DEFAULT 'started'
               CHECK (status IN ('started', 'ok', 'model_rate_limited', 'model_unavailable', 'error')),
  llm_calls    SMALLINT NOT NULL DEFAULT 0 CHECK (llm_calls >= 0),
  tool_calls   SMALLINT NOT NULL DEFAULT 0 CHECK (tool_calls >= 0),
  duration_ms  INTEGER CHECK (duration_ms IS NULL OR duration_ms >= 0),
  model        TEXT CHECK (model IS NULL OR char_length(model) <= 100)
);

CREATE INDEX IF NOT EXISTS idx_ai_usage_user_created
  ON public.ai_usage (user_id, created_at DESC);

ALTER TABLE public.ai_usage ENABLE ROW LEVEL SECURITY;
-- Політик для authenticated/anon немає навмисно: без політики RLS забороняє будь-який доступ.

REVOKE ALL ON public.ai_usage FROM anon, authenticated;
GRANT ALL ON public.ai_usage TO service_role;

-- ---------------------------------------------------------
-- Перевірка лімітів + реєстрація запиту (атомарно, без гонок)
-- Вікна: останні 60 секунд і останні 24 години.
-- Повертає: usage_id (якщо дозволено), allowed, retry_after_seconds (якщо ні).
-- Заблоковані спроби НЕ записуються: вони не коштують квоти моделі.
-- ---------------------------------------------------------
CREATE OR REPLACE FUNCTION public.ai_usage_begin(
  p_user_id         UUID,
  p_max_per_minute  INTEGER,
  p_max_per_day     INTEGER
)
RETURNS TABLE (usage_id BIGINT, allowed BOOLEAN, retry_after_seconds INTEGER)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_count   INTEGER;
  v_oldest  TIMESTAMPTZ;
  v_retry   INTEGER;
  v_id      BIGINT;
BEGIN
  IF p_max_per_minute < 1 OR p_max_per_day < 1 THEN
    RAISE EXCEPTION 'ai_usage_begin: ліміти мають бути додатними';
  END IF;

  -- Усі запити одного користувача проходять перевірку по черзі
  PERFORM pg_advisory_xact_lock(hashtextextended(p_user_id::text, 0));

  -- Ліміт за хвилину
  SELECT count(*) INTO v_count
    FROM public.ai_usage
   WHERE user_id = p_user_id AND created_at > now() - interval '1 minute';
  IF v_count >= p_max_per_minute THEN
    SELECT min(t.created_at) INTO v_oldest FROM (
      SELECT created_at FROM public.ai_usage
       WHERE user_id = p_user_id AND created_at > now() - interval '1 minute'
       ORDER BY created_at DESC LIMIT p_max_per_minute
    ) t;
    v_retry := GREATEST(1, CEIL(EXTRACT(EPOCH FROM (v_oldest + interval '1 minute' - now())))::INTEGER);
    RETURN QUERY SELECT NULL::BIGINT, FALSE, v_retry;
    RETURN;
  END IF;

  -- Ліміт за добу
  SELECT count(*) INTO v_count
    FROM public.ai_usage
   WHERE user_id = p_user_id AND created_at > now() - interval '24 hours';
  IF v_count >= p_max_per_day THEN
    SELECT min(t.created_at) INTO v_oldest FROM (
      SELECT created_at FROM public.ai_usage
       WHERE user_id = p_user_id AND created_at > now() - interval '24 hours'
       ORDER BY created_at DESC LIMIT p_max_per_day
    ) t;
    v_retry := GREATEST(1, CEIL(EXTRACT(EPOCH FROM (v_oldest + interval '24 hours' - now())))::INTEGER);
    RETURN QUERY SELECT NULL::BIGINT, FALSE, v_retry;
    RETURN;
  END IF;

  INSERT INTO public.ai_usage (user_id) VALUES (p_user_id) RETURNING id INTO v_id;
  RETURN QUERY SELECT v_id, TRUE, 0;
END;
$$;

-- ---------------------------------------------------------
-- Дописує результат запитання
-- ---------------------------------------------------------
CREATE OR REPLACE FUNCTION public.ai_usage_finish(
  p_usage_id    BIGINT,
  p_status      TEXT,
  p_llm_calls   INTEGER,
  p_tool_calls  INTEGER,
  p_duration_ms INTEGER,
  p_model       TEXT
)
RETURNS VOID
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE public.ai_usage
     SET status      = p_status,
         llm_calls   = GREATEST(0, p_llm_calls),
         tool_calls  = GREATEST(0, p_tool_calls),
         duration_ms = GREATEST(0, p_duration_ms),
         model       = left(p_model, 100)
   WHERE id = p_usage_id;
$$;

-- Функції може викликати лише service_role
REVOKE ALL ON FUNCTION public.ai_usage_begin(UUID, INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.ai_usage_finish(BIGINT, TEXT, INTEGER, INTEGER, INTEGER, TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ai_usage_begin(UUID, INTEGER, INTEGER) TO service_role;
GRANT EXECUTE ON FUNCTION public.ai_usage_finish(BIGINT, TEXT, INTEGER, INTEGER, INTEGER, TEXT) TO service_role;