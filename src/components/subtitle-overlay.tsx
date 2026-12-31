import { StyleSheet, Text, View } from 'react-native';

import { MCC_THEME } from '@/constants/mcc-theme';

export function SubtitleOverlay({
  mnText,
  origText,
  enabled,
  bilingual,
  fontSize,
  bottomOffset,
}: {
  mnText: string;
  origText: string;
  enabled: boolean;
  bilingual: boolean;
  fontSize: number;
  bottomOffset: number;
}) {
  if (!enabled || (!mnText && !origText)) return null;

  return (
    <View
      pointerEvents="none"
      style={[styles.wrap, { bottom: `${Math.max(4, Math.min(40, bottomOffset))}%` }]}>
      {mnText ? (
        <View style={styles.mnBox}>
          <Text style={[styles.mnText, { fontSize }]}>{mnText}</Text>
        </View>
      ) : null}
      {origText && (!mnText || bilingual) ? (
        <View style={styles.origBox}>
          <Text style={[styles.origText, { fontSize: Math.max(11, Math.round(fontSize * 0.68)) }]}>
            {origText}
          </Text>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    position: 'absolute',
    left: 12,
    right: 12,
    alignItems: 'center',
    gap: 3,
  },
  mnBox: {
    maxWidth: '92%',
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: 4,
    backgroundColor: 'rgba(0, 0, 0, 0.68)',
  },
  mnText: {
    color: '#ffffff',
    fontWeight: '600',
    textAlign: 'center',
    lineHeight: 24,
  },
  origBox: {
    maxWidth: '88%',
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 4,
    backgroundColor: 'rgba(0, 0, 0, 0.5)',
  },
  origText: {
    color: 'rgba(255, 255, 255, 0.82)',
    fontWeight: '400',
    textAlign: 'center',
  },
});
