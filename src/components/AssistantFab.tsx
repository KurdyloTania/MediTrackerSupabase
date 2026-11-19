// src/components/AssistantFab.tsx
// Кнопка входу в чат з асистентом: довга, з підписом, внизу ЛІВОРУЧ.
// Кнопка "додати ліки" лишається праворуч (right: 24, висота 58, bottom: 24), тому кнопки
// не стоять одна над одною. bottom: 27 вирівнює центри (24 + (58 - 52) / 2).
import React from 'react';
import { StyleSheet, Text, TouchableOpacity } from 'react-native';
import Icon from 'react-native-vector-icons/MaterialCommunityIcons';
import { COLORS } from '../theme/colors';

const C = COLORS;

export default function AssistantFab({ onPress }: { onPress: () => void }) {
  return (
    <TouchableOpacity
      style={styles.fab}
      onPress={onPress}
      activeOpacity={0.85}
      accessibilityRole="button"
      accessibilityLabel="Відкрити асистента"
    >
      <Icon name="robot-happy-outline" size={22} color={C.cream} />
      <Text style={styles.label}>Асистент</Text>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  fab: {
    position: 'absolute',
    left: 20,
    bottom: 27,
    height: 52,
    paddingHorizontal: 18,
    borderRadius: 26,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: C.darkGreen,
    shadowColor: C.darkGreen,
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.35,
    shadowRadius: 8,
    elevation: 8,
  },
  label: { color: C.cream, fontSize: 15, fontWeight: '700' },
});