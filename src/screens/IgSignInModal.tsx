// The visible Instagram sign-in page in a modal (used by Settings and by the share page).
// NO injected script, NO message handler: the app learns only the page ADDRESS. He types his own password.
import { useRef, useState } from 'react';
import { Button, Modal, SafeAreaView, View } from 'react-native';
import { WebView } from 'react-native-webview';

import { nextPhase, type SignInPhase } from '../core/igSession';
import { allowedTarget, currentOrigin } from '../native/igWeb';

interface Props {
  visible: boolean;
  /** An address under the origin to open first; default: the sign-in page. */
  startPath?: string;
  /** Called when the view closes. `left` = he left the sign-in pages (signed in, to be checked by one load). */
  onClose(left: boolean): void;
}

export default function IgSignInModal({ visible, startPath, onClose }: Props) {
  const phase = useRef<SignInPhase>('start');
  const [shown, setShown] = useState<SignInPhase>('start');
  const origin = currentOrigin();
  const originHost = new URL(origin).host;
  return (
    <Modal visible={visible} animationType="slide" onRequestClose={() => onClose(phase.current === 'signed-in')} onShow={() => { phase.current = 'start'; setShown('start'); }}>
      <SafeAreaView style={{ flex: 1 }}>
        <View style={{ padding: 8 }}>
          <Button title={shown === 'signed-in' ? 'Done' : 'Close'} onPress={() => onClose(phase.current === 'signed-in')} />
        </View>
        {visible ? (
          <WebView
            source={{ uri: `${origin}${startPath ?? '/accounts/login/'}` }}
            sharedCookiesEnabled={false}
            incognito={false}
            javaScriptEnabled
            onShouldStartLoadWithRequest={(r) => allowedTarget(r.url)}
            onNavigationStateChange={(n) => {
              const next = nextPhase(phase.current, n.url, originHost);
              if (next !== phase.current) {
                phase.current = next;
                setShown(next);
              }
            }}
          />
        ) : null}
      </SafeAreaView>
    </Modal>
  );
}
