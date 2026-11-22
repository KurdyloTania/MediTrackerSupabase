-- Тест етапу 6.1. Запускати ПІСЛЯ міграції (локально - з імітацією Supabase, див. етап 1).
\set ON_ERROR_STOP off
\set ON_ERROR_ROLLBACK on
BEGIN;

INSERT INTO auth.users(id) VALUES
  ('aaaaaaaa-0000-0000-0000-000000000001'),
  ('bbbbbbbb-0000-0000-0000-000000000002');

SET LOCAL ROLE service_role;

\echo '--- T1: перші 3 запити за хвилину дозволені (ліміт 3): очікується t,t,t'
SELECT allowed FROM ai_usage_begin('aaaaaaaa-0000-0000-0000-000000000001', 3, 100);
SELECT allowed FROM ai_usage_begin('aaaaaaaa-0000-0000-0000-000000000001', 3, 100);
SELECT allowed FROM ai_usage_begin('aaaaaaaa-0000-0000-0000-000000000001', 3, 100);

\echo '--- T2: 4-й запит заблоковано, retry_after = 60 (усі записи щойно створені): очікується f,60'
SELECT allowed, retry_after_seconds FROM ai_usage_begin('aaaaaaaa-0000-0000-0000-000000000001', 3, 100);

\echo '--- T3: заблокована спроба НЕ записується: очікується 3'
SELECT count(*) FROM ai_usage WHERE user_id = 'aaaaaaaa-0000-0000-0000-000000000001';

\echo '--- T4: інший користувач не залежить від першого: очікується t'
SELECT allowed FROM ai_usage_begin('bbbbbbbb-0000-0000-0000-000000000002', 3, 100);

\echo '--- T5: час спливає - найстаріший запис 40 с тому -> retry_after = 20: очікується f,20'
UPDATE ai_usage SET created_at = now() - interval '40 seconds'
 WHERE id = (SELECT min(id) FROM ai_usage WHERE user_id = 'aaaaaaaa-0000-0000-0000-000000000001');
UPDATE ai_usage SET created_at = now() - interval '10 seconds'
 WHERE user_id = 'aaaaaaaa-0000-0000-0000-000000000001'
   AND id <> (SELECT min(id) FROM ai_usage WHERE user_id = 'aaaaaaaa-0000-0000-0000-000000000001');
SELECT allowed, retry_after_seconds FROM ai_usage_begin('aaaaaaaa-0000-0000-0000-000000000001', 3, 100);

\echo '--- T6: усі записи старші за хвилину -> знову дозволено: очікується t'
UPDATE ai_usage SET created_at = now() - interval '2 minutes' WHERE user_id = 'aaaaaaaa-0000-0000-0000-000000000001';
SELECT allowed FROM ai_usage_begin('aaaaaaaa-0000-0000-0000-000000000001', 3, 100);

\echo '--- T7: добовий ліміт (2 за добу): 3 записи 5 год тому -> f, retry ~ 19 год (68400 с, +-5)'
DELETE FROM ai_usage WHERE user_id = 'bbbbbbbb-0000-0000-0000-000000000002';
INSERT INTO ai_usage(user_id, created_at, status) VALUES
  ('bbbbbbbb-0000-0000-0000-000000000002', now() - interval '5 hours', 'ok'),
  ('bbbbbbbb-0000-0000-0000-000000000002', now() - interval '4 hours', 'ok');
SELECT allowed, retry_after_seconds BETWEEN 68395 AND 68405 AS retry_ok
  FROM ai_usage_begin('bbbbbbbb-0000-0000-0000-000000000002', 10, 2);

\echo '--- T8: ai_usage_finish дописує результат: очікується ok,2,1,850,gemini-x'
SELECT usage_id AS uid FROM ai_usage_begin('aaaaaaaa-0000-0000-0000-000000000001', 100, 100) \gset
SELECT ai_usage_finish(:uid, 'ok', 2, 1, 850, 'gemini-x');
SELECT status, llm_calls, tool_calls, duration_ms, model FROM ai_usage WHERE id = :uid;

\echo '--- T9: хибний статус відхиляється CHECK (очікується помилка)'
SELECT ai_usage_finish(:uid, 'whatever', 0, 0, 0, 'x');

\echo '--- T10: неприпустимі ліміти -> помилка'
SELECT * FROM ai_usage_begin('aaaaaaaa-0000-0000-0000-000000000001', 0, 10);
RESET ROLE;

-- ===== безпека: користувачі не мають доступу =====
SET LOCAL ROLE authenticated;
SET LOCAL request.jwt.claim.sub = 'aaaaaaaa-0000-0000-0000-000000000001';
\echo '--- T11: authenticated не читає ai_usage (очікується permission denied)'
SELECT count(*) FROM ai_usage;
\echo '--- T12: authenticated не пише в ai_usage (очікується permission denied)'
INSERT INTO ai_usage(user_id) VALUES ('aaaaaaaa-0000-0000-0000-000000000001');
\echo '--- T13: authenticated не викликає ai_usage_begin (очікується permission denied)'
SELECT * FROM ai_usage_begin('aaaaaaaa-0000-0000-0000-000000000001', 100, 100);
\echo '--- T14: authenticated не викликає ai_usage_finish (очікується permission denied)'
SELECT ai_usage_finish(1, 'ok', 0, 0, 0, 'x');
RESET ROLE;

SET LOCAL ROLE anon;
\echo '--- T15: anon не має доступу до функції (очікується permission denied)'
SELECT * FROM ai_usage_begin('aaaaaaaa-0000-0000-0000-000000000001', 100, 100);
RESET ROLE;

\echo '--- T16: видалення користувача каскадно видаляє облік: очікується 0'
DELETE FROM auth.users WHERE id = 'bbbbbbbb-0000-0000-0000-000000000002';
SELECT count(*) FROM ai_usage WHERE user_id = 'bbbbbbbb-0000-0000-0000-000000000002';

ROLLBACK;