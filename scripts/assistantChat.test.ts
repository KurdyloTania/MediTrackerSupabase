// Запуск з кореня проєкту:  npx tsx --test scripts/assistantChat.test.ts
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  canSend, classifyHttpError, errorText, formatCountdown, makeLocalMessage, secondsLeft,
  stripMarkdown, usedDataLabel, getDeviceTimeZone, MAX_MESSAGE_LENGTH, SUGGESTIONS,
  parseAssistantText, highlightSegments, formatWait,
} from '../src/utils/assistantChat';

test('formatCountdown', () => {
  assert.equal(formatCountdown(0), '0 с');
  assert.equal(formatCountdown(42), '42 с');
  assert.equal(formatCountdown(59.9), '59 с');
  assert.equal(formatCountdown(60), '1 хв');
  assert.equal(formatCountdown(65), '1 хв 05 с');
  assert.equal(formatCountdown(125), '2 хв 05 с');
  assert.equal(formatCountdown(-5), '0 с');
});

test('secondsLeft: округлення вгору, не менше нуля', () => {
  assert.equal(secondsLeft(10_000, 9_001), 1);
  assert.equal(secondsLeft(10_000, 10_000), 0);
  assert.equal(secondsLeft(10_000, 20_000), 0);
  assert.equal(secondsLeft(60_000, 0), 60);
});

test('errorText: для кожного коду є зрозумілий текст; відлік підставляється', () => {
  const codes = ['rate_limited', 'user_rate_limited', 'unavailable', 'not_configured', 'network', 'unauthorized', 'invalid', 'conversation_missing', 'unknown'] as const;
  for (const c of codes) assert.ok(errorText(c, 0).length > 10, c);
  assert.match(errorText('rate_limited', 42), /42 с/);
  assert.match(errorText('rate_limited', 0), /Можна повторити/);
  assert.doesNotMatch(errorText('unknown'), /undefined|null|Error/);
});

test('classifyHttpError: відповіді Edge Function', () => {
  assert.deepEqual(
    classifyHttpError(429, { error: { code: 'ai_rate_limited', retry_after_seconds: 53 } }),
    { code: 'rate_limited', retryAfterSeconds: 53 });
  assert.deepEqual(classifyHttpError(429, {}, '30'), { code: 'rate_limited', retryAfterSeconds: 30 });
  assert.deepEqual(classifyHttpError(429, null, null), { code: 'rate_limited', retryAfterSeconds: undefined });
  assert.equal(classifyHttpError(503, { error: { code: 'ai_unavailable' } }).code, 'unavailable');
  assert.equal(classifyHttpError(503, { error: { code: 'ai_not_configured' } }).code, 'not_configured');
  assert.equal(classifyHttpError(502, { error: { code: 'ai_error' } }).code, 'unavailable');
  assert.equal(classifyHttpError(404, { error: { code: 'not_found' } }).code, 'conversation_missing');
  assert.equal(classifyHttpError(401, { error: { code: 'unauthorized' } }).code, 'unauthorized');
  assert.equal(classifyHttpError(400, { error: { code: 'invalid_request' } }).code, 'invalid');
  assert.equal(classifyHttpError(413, null).code, 'invalid');
  assert.equal(classifyHttpError(500, 'не json').code, 'unavailable');
  assert.equal(classifyHttpError(418, undefined).code, 'unknown');
});

test('canSend', () => {
  const base = { text: 'Привіт', sending: false, blockedSeconds: 0 };
  assert.equal(canSend(base), true);
  assert.equal(canSend({ ...base, text: '   ' }), false);
  assert.equal(canSend({ ...base, sending: true }), false);
  assert.equal(canSend({ ...base, blockedSeconds: 10 }), false);
  assert.equal(canSend({ ...base, text: 'а'.repeat(MAX_MESSAGE_LENGTH) }), true);
  assert.equal(canSend({ ...base, text: 'а'.repeat(MAX_MESSAGE_LENGTH + 1) }), false);
});

test('usedDataLabel: унікальні підписи, невідомі інструменти ігноруються', () => {
  assert.equal(usedDataLabel(null), null);
  assert.equal(usedDataLabel([]), null);
  assert.equal(usedDataLabel([{ name: 'get_schedule' }]), 'Використано: розклад');
  assert.equal(
    usedDataLabel([{ name: 'get_schedule' }, { name: 'get_statistics' }, { name: 'get_schedule' }]),
    'Використано: розклад, статистика');
  assert.equal(usedDataLabel([{ name: 'drop_table' }]), null);
  assert.equal(usedDataLabel('не масив' as never), null);
});

test('stripMarkdown: прибирає розмітку, зберігає текст і перенесення', () => {
  assert.equal(stripMarkdown('**Увага**: пий воду'), 'Увага: пий воду');
  assert.equal(stripMarkdown('# Заголовок\nТекст'), 'Заголовок\nТекст');
  assert.equal(stripMarkdown('* перше\n- друге'), '• перше\n• друге');
  assert.equal(stripMarkdown('• вже маркер'), '• вже маркер');
  assert.equal(stripMarkdown('```\ncode\n```'), 'code');
  assert.equal(stripMarkdown('a\n\n\n\nb'), 'a\n\nb');
  assert.equal(stripMarkdown('Звичайний текст 21:00.'), 'Звичайний текст 21:00.');
  assert.equal(stripMarkdown('2 * 3'), '2 * 3'); // зірочка всередині рядка не чіпається
});

test('makeLocalMessage: унікальні id', () => {
  const a = makeLocalMessage('user', 'x');
  const b = makeLocalMessage('user', 'x');
  assert.notEqual(a.id, b.id);
  assert.equal(a.role, 'user');
});

test('getDeviceTimeZone повертає непорожній рядок; підказки на місці', () => {
  assert.ok(getDeviceTimeZone().length > 0);
  assert.equal(SUGGESTIONS.length, 4);
  for (const s of SUGGESTIONS) assert.ok(s.length <= MAX_MESSAGE_LENGTH);
});

test('parseAssistantText: абзаци й списки', () => {
  assert.deepEqual(parseAssistantText('Привіт!'), [{ type: 'p', text: 'Привіт!' }]);
  assert.deepEqual(
    parseAssistantText('Сьогодні ввечері:\n• 21:00 — Омепразол\n• 22:00 — Вітамін\n\nНічого більше.'),
    [
      { type: 'p', text: 'Сьогодні ввечері:' },
      { type: 'ul', items: ['21:00 — Омепразол', '22:00 — Вітамін'] },
      { type: 'p', text: 'Нічого більше.' },
    ]);
  assert.deepEqual(parseAssistantText('* перше\n- друге'), [{ type: 'ul', items: ['перше', 'друге'] }]);
  assert.deepEqual(parseAssistantText('рядок 1\nрядок 2'), [{ type: 'p', text: 'рядок 1\nрядок 2' }]);
  assert.deepEqual(parseAssistantText('   '), []);
  assert.deepEqual(parseAssistantText('**Жирний** текст'), [{ type: 'p', text: 'Жирний текст' }]);
});

test('highlightSegments: час і відсотки виділяються, дата ні', () => {
  assert.deepEqual(highlightSegments('Прийом о 21:00 і 8:05.'), [
    { text: 'Прийом о ', strong: false },
    { text: '21:00', strong: true },
    { text: ' і ', strong: false },
    { text: '8:05', strong: true },
    { text: '.', strong: false },
  ]);
  assert.deepEqual(highlightSegments('Дотримання 86% та 33,3 %'), [
    { text: 'Дотримання ', strong: false },
    { text: '86%', strong: true },
    { text: ' та ', strong: false },
    { text: '33,3 %', strong: true },
  ]);
  assert.deepEqual(highlightSegments('з 05.11.2026'), [{ text: 'з 05.11.2026', strong: false }]);
  assert.deepEqual(highlightSegments(''), [{ text: '', strong: false }]);
  assert.equal(highlightSegments('0 3 12345').some(x => x.strong), false);
});

test('formatWait: секунди, хвилини, години', () => {
  assert.equal(formatWait(45), '45 с');
  assert.equal(formatWait(65), '1 хв 05 с');
  assert.equal(formatWait(3599), '59 хв 59 с');
  assert.equal(formatWait(3600), '1 год');
  assert.equal(formatWait(7260), '2 год 1 хв');
  assert.equal(formatWait(68400), '19 год');
  assert.equal(formatWait(-1), '0 с');
});

test('classifyHttpError: власний ліміт користувача відрізняється від ліміту моделі', () => {
  assert.deepEqual(
    classifyHttpError(429, { error: { code: 'user_rate_limited', limit: 'minute', retry_after_seconds: 23 } }),
    { code: 'user_rate_limited', retryAfterSeconds: 23, limit: 'minute' });
  assert.deepEqual(
    classifyHttpError(429, { error: { code: 'user_rate_limited', limit: 'day', retry_after_seconds: 7200 } }),
    { code: 'user_rate_limited', retryAfterSeconds: 7200, limit: 'day' });
  // невідомий limit -> minute; час із заголовка, якщо в тілі немає
  assert.deepEqual(
    classifyHttpError(429, { error: { code: 'user_rate_limited', limit: 'week' } }, '30'),
    { code: 'user_rate_limited', retryAfterSeconds: 30, limit: 'minute' });
  // ліміт моделі лишається rate_limited
  assert.equal(classifyHttpError(429, { error: { code: 'ai_rate_limited', retry_after_seconds: 53 } }).code, 'rate_limited');
});

test('errorText: user_rate_limited - різні тексти для хвилини, доби й закінчення відліку', () => {
  assert.match(errorText('user_rate_limited', 23, 'minute'), /Забагато запитань.*23 с/);
  assert.match(errorText('user_rate_limited', 7260, 'day'), /добовий ліміт.*2 год 1 хв/);
  assert.match(errorText('user_rate_limited', 0, 'day'), /Ліміт оновлено/);
  assert.doesNotMatch(errorText('user_rate_limited', 5, 'minute'), /перевантажений/);
  assert.match(errorText('rate_limited', 30), /перевантажений/);
});