CREATE OR REPLACE FUNCTION public.ai_purge_old_data(
  p_conversation_days INTEGER DEFAULT 30,
  p_usage_days        INTEGER DEFAULT 90
)
RETURNS TABLE (deleted_conversations BIGINT, deleted_usage BIGINT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_conv  BIGINT;
  v_usage BIGINT;
BEGIN
  IF p_conversation_days < 1 OR p_usage_days < 1 THEN
    RAISE EXCEPTION 'ai_purge_old_data: кількість днів має бути додатною';
  END IF;

  -- updated_at розмови оновлюється при кожному новому повідомленні
  WITH d AS (
    DELETE FROM public.ai_conversations
     WHERE updated_at < now() - make_interval(days => p_conversation_days)
    RETURNING 1
  ) SELECT count(*) INTO v_conv FROM d;

  WITH d AS (
    DELETE FROM public.ai_usage
     WHERE created_at < now() - make_interval(days => p_usage_days)
    RETURNING 1
  ) SELECT count(*) INTO v_usage FROM d;

  RETURN QUERY SELECT v_conv, v_usage;
END;
$$;

REVOKE ALL ON FUNCTION public.ai_purge_old_data(INTEGER, INTEGER) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.ai_purge_old_data(INTEGER, INTEGER) TO service_role;

-- Щоденний запуск, якщо pg_cron доступний
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_extension WHERE extname = 'pg_cron') THEN
    PERFORM cron.schedule('ai-purge-daily', '17 3 * * *', 'select public.ai_purge_old_data(30, 90)');
  ELSE
    RAISE NOTICE 'pg_cron не ввімкнено: автоматичне прибирання не заплановано. Увімкніть розширення й виконайте цей файл ще раз.';
  END IF;
END
$$;