import MaterialIcons from '@expo/vector-icons/MaterialIcons';
import { SymbolView, type SFSymbol } from 'expo-symbols';
import type { ComponentProps } from 'react';
import { Platform } from 'react-native';

export function AppIcon({
  sf,
  md,
  size = 20,
  color,
}: {
  sf: SFSymbol;
  md: ComponentProps<typeof MaterialIcons>['name'];
  size?: number;
  color: string;
}) {
  if (Platform.OS === 'ios') {
    return (
      <SymbolView
        name={sf}
        tintColor={color}
        resizeMode="scaleAspectFit"
        style={{ width: size, height: size }}
      />
    );
  }
  return <MaterialIcons name={md} size={size} color={color} />;
}
