// Plain text and input that use the system colours, so text shows in the light and in the dark appearance.
// Function fix, not design: React Native Text is black by default, which is invisible on a black dark screen.
import { PlatformColor, Text as RNText, TextInput as RNTextInput, type TextInputProps, type TextProps } from 'react-native';

export const colors = {
  text: PlatformColor('label'),
  background: PlatformColor('systemBackground'),
  placeholder: PlatformColor('placeholderText'),
  separator: PlatformColor('separator'),
};

export function Text({ style, ...rest }: TextProps) {
  return <RNText style={[{ color: colors.text }, style]} {...rest} />;
}

export function TextInput({ style, ...rest }: TextInputProps) {
  return <RNTextInput placeholderTextColor={colors.placeholder} style={[{ color: colors.text }, style]} {...rest} />;
}
