-- Відкат етапу 6.1 (видаляє облік використання!)
DROP FUNCTION IF EXISTS public.ai_usage_begin(UUID, INTEGER, INTEGER);
DROP FUNCTION IF EXISTS public.ai_usage_finish(BIGINT, TEXT, INTEGER, INTEGER, INTEGER, TEXT);
DROP TABLE IF EXISTS public.ai_usage;