// The "Sign in to Instagram" button of the share page offer.
// MITIGATION (not a proved cause): in cloud trials 4 of 8 first taps gave `press in` and then no `press`. The page has no scroll
// container, so the sign-in view opens on touch DOWN; the press (touch up) calls the same function, which opens only once.
// Crumbs: press in, press out, touch cancel, tapped. Words and numbers only.
import { useEffect } from 'react';
import { Pressable, StyleSheet } from 'react-native';

import { Text } from '../ui/Themed';

export interface IgOfferButtonProps {
  /** Opens the sign-in view. Idempotent: the caller opens it once. */
  onOpen(source: 'press-in' | 'press'): void;
  log(line: string): void;
  appState(): string;
  /** Called once when the button is mounted (the tests count mounts). */
  onMount?(): void;
  /** Called with the button rectangle (evidence for the first-tap check). */
  onShown?(l: { x: number; y: number; width: number; height: number }): void;
}

export default function IgOfferButton({ onOpen, log, appState, onMount, onShown }: IgOfferButtonProps) {
  useEffect(() => {
    onMount?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel="Sign in to Instagram"
      hitSlop={12}
      style={styles.offerButton}
      onLayout={(e) => onShown?.(e.nativeEvent.layout)}
      onPressIn={() => {
        log(`share page: sign-in press in, app ${appState()}`);
        onOpen('press-in');
      }}
      onPressOut={() => log('share page: sign-in press out')}
      onTouchCancel={() => log('share page: sign-in touch cancelled')}
      onPress={() => {
        log('share page: sign-in tapped');
        onOpen('press');
      }}
    >
      <Text style={styles.offerText}>Sign in to Instagram</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  offerButton: { paddingVertical: 12, alignItems: 'center' },
  offerText: { color: '#007aff', fontSize: 20 },
});
