import { Pressable, StyleSheet, Text, View } from 'react-native';

import { MCC_THEME } from '@/constants/mcc-theme';

export function LeaseBanner({
  deviceLabel,
  onTakeover,
}: {
  deviceLabel: string;
  onTakeover: () => void;
}) {
  return (
    <View style={styles.banner}>
      <Text style={styles.text} numberOfLines={2}>
        {deviceLabel || 'Өөр төхөөрөмж'} дээр идэвхтэй байна.
      </Text>
      <Pressable onPress={onTakeover} style={styles.btn}>
        <Text style={styles.btnText}>Энд үргэлжлүүлэх</Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 9,
    backgroundColor: MCC_THEME.warnBg,
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(255, 215, 130, 0.45)',
  },
  text: {
    flex: 1,
    color: MCC_THEME.warn,
    fontSize: 12.5,
    fontWeight: '600',
  },
  btn: {
    backgroundColor: MCC_THEME.accentStrong,
    paddingHorizontal: 11,
    paddingVertical: 6,
    borderRadius: 8,
    borderCurve: 'continuous',
  },
  btnText: {
    color: '#fff',
    fontSize: 12,
    fontWeight: '700',
  },
});
