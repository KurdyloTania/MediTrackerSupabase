// src/screens/AssistantScreen.tsx
// Екран чату з AI-асистентом. Відкривається плаваючою кнопкою на головному екрані.
import React, {
  useCallback, useEffect, useLayoutEffect, useRef, useState,
} from 'react';
import {
  View, Text, StyleSheet, FlatList, TextInput, TouchableOpacity,
  KeyboardAvoidingView, Platform, ActivityIndicator, Alert, Animated,
} from 'react-native';
import Icon from 'react-native-vector-icons/MaterialCommunityIcons';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { COLORS } from '../theme/colors';
import {
  AssistantError, deleteAllConversations, loadLatestConversation, sendAssistantMessage,
} from '../services/aiAssistant';
import {
  AssistantErrorCode, ChatMessage, MAX_MESSAGE_LENGTH, SUGGESTIONS, canSend, errorText,
  highlightSegments, makeLocalMessage, parseAssistantText, secondsLeft, usedDataLabel, UserLimit,
} from '../utils/assistantChat';

const C = COLORS;

const TOP_GAP = 16;
const HEADER_HEIGHT = 56;

interface ChatError {
  code: AssistantErrorCode;
  retryText: string | null;
  limit?: UserLimit;
}

// ───────────────────────────── допоміжне ─────────────────────────────

function formatTime(iso: string): string {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

// ───────────────────────────── дрібні компоненти ─────────────────────────────

/** Текст із виділеним жирним часом і відсотками. */
function RichText({ text, style }: { text: string; style: object }) {
  return (
    <Text selectable style={style}>
      {highlightSegments(text).map((seg, i) =>
        seg.strong ? <Text key={i} style={styles.strong}>{seg.text}</Text> : seg.text,
      )}
    </Text>
  );
}


function ListItem({ item }: { item: string }) {
  const m = item.match(/^(\d{1,2}:\d{2})\s*[—–-]\s*(.+)$/);
  if (m) {
    return (
      <View style={styles.li}>
        <View style={styles.timePill}>
          <Text style={styles.timePillText}>{m[1]}</Text>
        </View>
        <RichText text={m[2]} style={styles.liText} />
      </View>
    );
  }
  return (
    <View style={styles.li}>
      <View style={styles.liDot} />
      <RichText text={item} style={styles.liText} />
    </View>
  );
}

function AssistantCard({ message }: { message: ChatMessage }) {
  const blocks = parseAssistantText(message.content);
  const usedData = usedDataLabel(message.tool_calls);
  return (
    <View style={[styles.row, styles.rowBot]}>
      <View style={styles.botAvatar}>
        <Icon name="robot-happy-outline" size={18} color={C.cream} />
      </View>
      <View style={styles.botContent}>
        <View style={styles.metaRow}>
          <Text style={styles.senderName}>Меді-асистент</Text>
          <Text style={styles.timeText}>{formatTime(message.created_at)}</Text>
        </View>
        <View style={styles.card}>
          {blocks.length === 0 ? <Text selectable style={styles.p}>{message.content}</Text> : null}
          {blocks.map((b, i) =>
            b.type === 'p' ? (
              <RichText key={i} text={b.text} style={[styles.p, i > 0 && styles.blockGap]} />
            ) : (
              <View key={i} style={[styles.list, i > 0 && styles.blockGap]}>
                {b.items.map((item, j) => <ListItem key={j} item={item} />)}
              </View>
            ),
          )}
          {usedData ? (
            <View style={styles.source}>
              <Icon name="database-outline" size={13} color={C.textSub} />
              <Text style={styles.sourceText}>{usedData}</Text>
            </View>
          ) : null}
        </View>
      </View>
    </View>
  );
}

function MessageBubble({ message }: { message: ChatMessage }) {
  if (message.role === 'assistant') return <AssistantCard message={message} />;
  return (
    <View style={[styles.row, styles.rowUser]}>
      <View style={styles.userBubble}>
        <Text selectable style={styles.userText}>{message.content}</Text>
      </View>
      <Text style={styles.userTime}>{formatTime(message.created_at)}</Text>
    </View>
  );
}

function TypingBubble() {
  const dots = useRef([0, 1, 2].map(() => new Animated.Value(0.3))).current;
  useEffect(() => {
    const loops = dots.map((v, i) =>
      Animated.loop(
        Animated.sequence([
          Animated.delay(i * 160),
          Animated.timing(v, { toValue: 1, duration: 320, useNativeDriver: true }),
          Animated.timing(v, { toValue: 0.3, duration: 320, useNativeDriver: true }),
          Animated.delay((2 - i) * 160),
        ]),
      ),
    );
    loops.forEach(l => l.start());
    return () => loops.forEach(l => l.stop());
  }, [dots]);

  return (
    <View style={[styles.row, styles.rowBot]} accessible accessibilityLabel="Асистент друкує відповідь">
      <View style={styles.botAvatar}>
        <Icon name="robot-happy-outline" size={18} color={C.cream} />
      </View>
      <View style={styles.botContent}>
        <View style={styles.metaRow}>
          <Text style={styles.senderName}>Меді-асистент</Text>
        </View>
        <View style={[styles.card, styles.typing]}>
          {dots.map((v, i) => <Animated.View key={i} style={[styles.dot, { opacity: v }]} />)}
        </View>
      </View>
    </View>
  );
}

function HeaderIcon({ icon, label, onPress }: { icon: string; label: string; onPress: () => void }) {
  return (
    <TouchableOpacity
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={styles.headerBtn}
      hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
    >
      <Icon name={icon} size={22} color={C.cream} />
    </TouchableOpacity>
  );
}

function EmptyState({ onPick, disabled }: { onPick: (text: string) => void; disabled: boolean }) {
  return (
    <View style={styles.empty}>
      <View style={styles.emptyIcon}>
        <Icon name="medical-bag" size={38} color={C.cream} />
        <View style={styles.onlineDot} />
      </View>
      <Text style={styles.eyebrow}>ВАШ ПОМІЧНИК З ЛІКУВАННЯМ</Text>
      <Text style={styles.emptyTitle}>Вітаю! Чим можу допомогти?</Text>
      <Text style={styles.emptySub}>
        Можу знайти інформацію у вашому розкладі, історії прийомів і списку ліків.
      </Text>
      {SUGGESTIONS.map(s => (
        <TouchableOpacity
          key={s}
          style={[styles.chip, disabled && styles.chipDisabled]}
          onPress={() => onPick(s)}
          disabled={disabled}
          accessibilityRole="button"
        >
          <View style={styles.chipIcon}><Icon name="message-text-outline" size={17} color={C.darkGreen} /></View>
          <Text style={styles.chipText}>{s}</Text>
          <Icon name="arrow-top-left" size={17} color={C.textSub} />
        </TouchableOpacity>
      ))}
    </View>
  );
}

// ───────────────────────────── екран ─────────────────────────────

export default function AssistantScreen({ navigation }: any) {
  const insets = useSafeAreaInsets();
  const listRef = useRef<FlatList<ChatMessage>>(null);
  const mounted = useRef(true);
  const openedAtTop = useRef(false);

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<ChatError | null>(null);
  const [blockedUntil, setBlockedUntil] = useState(0);
  const [now, setNow] = useState(Date.now());

  const blockedSeconds = secondsLeft(blockedUntil, now);
  const isEmpty = messages.length === 0;

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  // Відновлюємо останню свіжу розмову
  useEffect(() => {
    let cancelled = false;
    loadLatestConversation()
      .then(r => {
        if (cancelled) return;
        setConversationId(r.conversationId);
        setMessages(r.messages);
      })
      .catch(() => { /* не вдалося - просто починаємо з порожнього чату */ })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, []);

  // Зворотний відлік після 429
  useEffect(() => {
    if (blockedUntil <= Date.now()) return;
    setNow(Date.now());
    const id = setInterval(() => {
      const t = Date.now();
      setNow(t);
      if (t >= blockedUntil) clearInterval(id);
    }, 1000);
    return () => clearInterval(id);
  }, [blockedUntil]);

  const startNew = useCallback(() => {
    setMessages([]);
    setConversationId(null);
    setError(null);
    setInput('');
    openedAtTop.current = false;
  }, []);

  const confirmDelete = useCallback(() => {
    Alert.alert(
      'Видалити історію?',
      'Усі ваші розмови з асистентом буде видалено безповоротно.',
      [
        { text: 'Скасувати', style: 'cancel' },
        {
          text: 'Видалити',
          style: 'destructive',
          onPress: async () => {
            try {
              await deleteAllConversations();
              if (mounted.current) startNew();
            } catch {
              Alert.alert('Помилка', 'Не вдалося видалити історію. Спробуйте ще раз.');
            }
          },
        },
      ],
    );
  }, [startNew]);

  // Рідну шапку iOS вимикаємо повністю (вона напівпрозора, розмиває вміст і перекриває екран) -
  // замість неї нижче малюється власна суцільна шапка.
  useLayoutEffect(() => {
    navigation.setOptions({ headerShown: false });
  }, [navigation]);

  /** Безпечно прокручує до найновішого повідомлення (в inverted-списку це зсув 0). */
  const scrollToNewest = useCallback(() => {
    try {
      const list = listRef.current;
      if (list && typeof list.scrollToOffset === 'function') {
        list.scrollToOffset({ offset: 0, animated: true });
      }
    } catch {
      /* прокрутка - лише зручність, помилка тут не має ламати відправку */
    }
  }, []);

  const send = useCallback(async (raw: string, isRetry = false) => {
    const text = raw.trim();
    if (!text || sending) return;

    setError(null);
    if (!isRetry) {
      setMessages(m => [...m, makeLocalMessage('user', text)]);
      setInput('');
      scrollToNewest();
    }
    setSending(true);
    try {
      const result = await sendAssistantMessage(text, conversationId);
      if (!mounted.current) return;
      setConversationId(result.conversationId);
      setMessages(m => [...m, result.message]);
    } catch (e) {
      if (!mounted.current) return;
      const err = e instanceof AssistantError ? e : new AssistantError('unknown');
      if (err.code === 'conversation_missing') setConversationId(null);
      if (err.code === 'rate_limited' || err.code === 'user_rate_limited') {
        setBlockedUntil(Date.now() + (err.retryAfterSeconds ?? 60) * 1000);
      }
      setError({ code: err.code, retryText: text, limit: err.limit });
    } finally {
      if (mounted.current) setSending(false);
    }
  }, [conversationId, sending, scrollToNewest]);

  // Чат - «перевернутий» список (inverted): зсув 0 завжди означає, що видно найновіше повідомлення,
  // а короткий чат притискається до верху. Ручна прокрутка й підрахунок висот більше не потрібні.
  const reversed = React.useMemo(() => [...messages].reverse(), [messages]);

  const sendEnabled = canSend({ text: input, sending, blockedSeconds });
  const showRetry = !!error?.retryText && !sending && blockedSeconds === 0;

  return (
    <View style={styles.container}>
      <View style={[styles.header, { paddingTop: insets.top, height: insets.top + HEADER_HEIGHT }]}>
        <TouchableOpacity
          onPress={() => navigation.goBack()}
          accessibilityRole="button"
          accessibilityLabel="Назад"
          style={styles.backBtn}
          hitSlop={{ top: 6, bottom: 6, left: 6, right: 6 }}
        >
          <Icon name="chevron-left" size={26} color={C.cream} />
          <Text style={styles.backText}>Назад</Text>
        </TouchableOpacity>
        <Text style={styles.headerTitle} pointerEvents="none">Асистент</Text>
        <View style={styles.headerRight}>
          <HeaderIcon icon="plus" label="Нова розмова" onPress={startNew} />
          <HeaderIcon icon="trash-can-outline" label="Видалити історію" onPress={confirmDelete} />
        </View>
      </View>
    <KeyboardAvoidingView
      style={styles.flex}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
      keyboardVerticalOffset={insets.top + HEADER_HEIGHT}
    >
      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator color={C.darkGreen} />
        </View>
      ) : (
        <FlatList
          key={isEmpty ? 'empty' : 'chat'}
          ref={listRef}
          data={isEmpty ? [] : reversed}
          inverted={!isEmpty}
          keyExtractor={m => m.id}
          renderItem={({ item }) => <MessageBubble message={item} />}
          scrollEnabled={!isEmpty}
          contentContainerStyle={isEmpty ? styles.listEmpty : styles.listChat}
          ListEmptyComponent={
            <EmptyState onPick={t => send(t)} disabled={sending || blockedSeconds > 0} />
          }
          // в inverted-списку «header» - це низ чату
          ListHeaderComponent={sending ? <TypingBubble /> : undefined}
          contentInsetAdjustmentBehavior="never"
          automaticallyAdjustContentInsets={false}
          // при вході показуємо розмову з початку (перше повідомлення), а не з кінця
          onContentSizeChange={() => {
            if (openedAtTop.current || isEmpty) return;
            openedAtTop.current = true;
            try { listRef.current?.scrollToEnd({ animated: false }); } catch { /* не критично */ }
          }}
          // не даємо «відтягувати» список за межі першого/останнього повідомлення
          bounces={false}
          overScrollMode="never"
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        />
      )}

      {error ? (
        <View style={styles.errorBox} accessibilityLiveRegion="polite">
          <Icon name="alert-circle-outline" size={18} color={C.warn} />
          <Text style={styles.errorText}>{errorText(error.code, blockedSeconds, error.limit)}</Text>
          {showRetry ? (
            <TouchableOpacity
              onPress={() => send(error.retryText ?? '', true)}
              accessibilityRole="button"
            >
              <Text style={styles.retryText}>Ще раз</Text>
            </TouchableOpacity>
          ) : null}
        </View>
      ) : null}

      <Text style={styles.disclaimer}>Асистент не лікар і не замінює консультацію фахівця</Text>

      <View style={[styles.inputRow, { paddingBottom: Math.max(insets.bottom, 12) }]}>
        <TextInput
          style={styles.input}
          value={input}
          onChangeText={setInput}
          placeholder="Запитайте про ваші ліки…"
          placeholderTextColor={C.textSub}
          multiline
          maxLength={MAX_MESSAGE_LENGTH}
          accessibilityLabel="Повідомлення"
        />
        <TouchableOpacity
          style={[styles.sendBtn, !sendEnabled && styles.sendBtnDisabled]}
          onPress={() => send(input)}
          disabled={!sendEnabled}
          accessibilityRole="button"
          accessibilityLabel="Надіслати"
        >
          <Icon name="arrow-up" size={24} color={C.cream} />
        </TouchableOpacity>
      </View>
    </KeyboardAvoidingView>
    </View>
  );
}

const styles = StyleSheet.create({
  // під напівпрозорою шапкою має бути той самий зелений, а не кремовий фон - інакше шапка світлішає
  container: { flex: 1, backgroundColor: C.creamLight },
  flex: { flex: 1, backgroundColor: C.creamLight },
  center: { flex: 1, alignItems: 'center', justifyContent: 'center' },

  header: {
    backgroundColor: C.darkGreen, flexDirection: 'row', alignItems: 'center',
    justifyContent: 'space-between', paddingHorizontal: 10,
  },
  backBtn: { flexDirection: 'row', alignItems: 'center', height: 42, paddingRight: 8 },
  backText: { fontSize: 17, color: C.cream },
  headerTitle: {
    position: 'absolute', left: 0, right: 0, bottom: 0, height: HEADER_HEIGHT,
    textAlign: 'center', textAlignVertical: 'center', lineHeight: HEADER_HEIGHT,
    fontSize: 17, fontWeight: '700', color: C.cream,
  },
  headerRight: { flexDirection: 'row', alignItems: 'center' },
  headerBtn: { width: 42, height: 42, alignItems: 'center', justifyContent: 'center', borderRadius: 21 },

  // inverted: paddingBottom - це візуальний верх, paddingTop - візуальний низ; flex-end = притиснуто до верху
  listChat: { flexGrow: 1, justifyContent: 'flex-end', paddingHorizontal: 16, paddingTop: 16, paddingBottom: TOP_GAP },
  listEmpty: { flexGrow: 1, justifyContent: 'center', paddingHorizontal: 16, paddingTop: 20, paddingBottom: 16 },

  row: { marginBottom: 20 },
  rowUser: { alignSelf: 'flex-end', alignItems: 'flex-end', maxWidth: '82%' },
  rowBot: { alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'flex-start', maxWidth: '96%', gap: 10 },
  botAvatar: {
    width: 34, height: 34, borderRadius: 17, backgroundColor: C.darkGreen,
    alignItems: 'center', justifyContent: 'center', marginTop: 2,
  },
  botContent: { flex: 1, minWidth: 0 },

  metaRow: { flexDirection: 'row', alignItems: 'baseline', gap: 8, marginBottom: 5, marginLeft: 4 },
  senderName: { fontSize: 12, fontWeight: '700', color: C.darkGreen },
  timeText: { fontSize: 11, color: C.textSub },
  userTime: { fontSize: 11, color: C.textSub, marginTop: 4, marginRight: 4 },

  userBubble: {
    backgroundColor: C.darkGreen, paddingVertical: 12, paddingHorizontal: 16,
    borderRadius: 22, borderBottomRightRadius: 6,
    shadowColor: C.darkGreen, shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.18, shadowRadius: 8, elevation: 3,
  },
  userText: { fontSize: 15.5, lineHeight: 22, color: C.cream },

  card: {
    backgroundColor: C.surface, borderRadius: 20, borderTopLeftRadius: 6,
    borderWidth: 1, borderColor: C.borderLight,
    paddingVertical: 14, paddingHorizontal: 16,
    shadowColor: C.darkGreen, shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.07, shadowRadius: 10, elevation: 2,
  },
  p: { fontSize: 15.5, lineHeight: 24, color: C.text },
  strong: { fontWeight: '800', color: C.darkGreen },
  blockGap: { marginTop: 12 },
  list: { gap: 10 },
  li: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  liDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: C.softGreen, marginTop: 9 },
  liText: { flex: 1, fontSize: 15.5, lineHeight: 24, color: C.text },
  timePill: {
    backgroundColor: C.creamLight, borderRadius: 9, borderWidth: 1, borderColor: C.borderLight,
    paddingHorizontal: 8, paddingVertical: 2, marginTop: 1,
  },
  timePillText: { fontSize: 13.5, lineHeight: 20, fontWeight: '800', color: C.darkGreen },
  source: {
    flexDirection: 'row', alignItems: 'center', gap: 7, marginTop: 14,
    paddingTop: 11, borderTopWidth: 1, borderTopColor: C.borderLight,
  },
  sourceText: { fontSize: 11, color: C.textSub, fontWeight: '600' },

  typing: { flexDirection: 'row', alignItems: 'center', gap: 6, paddingVertical: 15, paddingHorizontal: 17 },
  dot: { width: 7, height: 7, borderRadius: 4, backgroundColor: C.softGreen },

  empty: { width: '100%', alignItems: 'center', paddingTop: 20, paddingBottom: 12 },
  emptyIcon: {
    width: 82, height: 82, borderRadius: 27, backgroundColor: C.darkGreen,
    alignItems: 'center', justifyContent: 'center', marginBottom: 18,
    shadowColor: C.darkGreen, shadowOffset: { width: 0, height: 7 },
    shadowOpacity: 0.16, shadowRadius: 12, elevation: 5,
  },
  onlineDot: { position: 'absolute', right: 3, bottom: 3, width: 14, height: 14, borderRadius: 7, backgroundColor: C.softGreen, borderWidth: 2, borderColor: C.creamLight },
  eyebrow: { fontSize: 10, letterSpacing: 1.5, fontWeight: '800', color: C.textSub, marginBottom: 8 },
  emptyTitle: { fontSize: 23, lineHeight: 29, fontWeight: '800', color: C.darkGreen, textAlign: 'center', marginBottom: 9, paddingHorizontal: 10 },
  emptySub: { fontSize: 14, lineHeight: 21, color: C.textSub, textAlign: 'center', marginBottom: 22, paddingHorizontal: 12, maxWidth: 330 },
  chip: {
    width: '100%', flexDirection: 'row', alignItems: 'center', gap: 11,
    backgroundColor: C.surface, borderWidth: 1, borderColor: C.borderLight,
    borderRadius: 16, paddingVertical: 13, paddingHorizontal: 13, marginBottom: 9,
  },
  chipIcon: { width: 32, height: 32, borderRadius: 11, backgroundColor: C.creamLight, alignItems: 'center', justifyContent: 'center' },
  chipDisabled: { opacity: 0.5 },
  chipText: { flex: 1, fontSize: 13, lineHeight: 18, fontWeight: '600', color: C.darkGreen },

  errorBox: {
    flexDirection: 'row', alignItems: 'center', gap: 8, marginHorizontal: 14,
    marginBottom: 8, padding: 12, backgroundColor: C.warnBg,
    borderRadius: 14, borderWidth: 1, borderColor: C.warn,
  },
  errorText: { flex: 1, fontSize: 13, lineHeight: 18, color: C.text },
  retryText: { fontSize: 13, fontWeight: '800', color: C.darkGreen, padding: 3 },

  disclaimer: {
    fontSize: 10, lineHeight: 15, color: C.textSub, textAlign: 'center',
    paddingHorizontal: 16, paddingTop: 8, paddingBottom: 5,
  },
  inputRow: {
    flexDirection: 'row', alignItems: 'flex-end', gap: 9,
    paddingHorizontal: 14, paddingTop: 8, backgroundColor: C.creamLight,
    borderTopWidth: 1, borderTopColor: C.borderLight,
  },
  input: {
    flex: 1, minHeight: 50, maxHeight: 124, borderRadius: 18,
    borderWidth: 1, borderColor: C.border, backgroundColor: C.surface,
    paddingHorizontal: 17, paddingTop: Platform.OS === 'ios' ? 14 : 12, paddingBottom: 11,
    fontSize: 15, lineHeight: 21, color: C.text,
  },
  sendBtn: {
    width: 50, height: 50, borderRadius: 17, backgroundColor: C.darkGreen,
    alignItems: 'center', justifyContent: 'center',
    shadowColor: C.darkGreen, shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.16, shadowRadius: 6, elevation: 3,
  },
  sendBtnDisabled: { opacity: 0.38, shadowOpacity: 0 },
});