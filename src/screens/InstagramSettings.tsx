// Settings -> Instagram (round 10, B82): the sign-in that he types himself in Instagram's own page.
// The sign-in view is a plain visible web view: NO injected script, NO message handler, no field is read by the app.
// The app learns only the page ADDRESS (to know that he left the sign-in pages). The password and the session stay in WebKit.
import { useRef, useState } from 'react';
import { Button, Modal, SafeAreaView, View } from 'react-native';
import { WebView } from 'react-native-webview';
import { Text } from '../ui/Themed';

import { nextPhase, sessionLabel, type SignInPhase } from '../core/igSession';
import { allowedTarget, confirmSignedIn, currentOrigin, signOutInstagram, useIgSession } from '../native/igWeb';
import { s } from './parts';

export default function InstagramSettings() {
  const session = useIgSession();
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState('');
  const [working, setWorking] = useState(false);
  const phase = useRef<SignInPhase>('start');
  const [shown, setShown] = useState<SignInPhase>('start');

  const origin = currentOrigin();
  const originHost = new URL(origin).host;

  const close = async () => {
    setOpen(false);
    if (phase.current === 'signed-in') {
      setWorking(true);
      setMessage('Checking the sign-in...');
      const ok = await confirmSignedIn();
      setMessage(ok ? 'Signed in.' : 'The sign-in was not completed.');
      setWorking(false);
    } else {
      setMessage('The sign-in was not completed.');
    }
  };

  return (
    <View style={{ gap: 6 }}>
      <Text style={s.heading}>Instagram</Text>
      <Text selectable>{sessionLabel(session)}</Text>
      <Text>
        Some posts are given only to a signed-in viewer. You sign in on Instagram's own page. The app does not see your password. The sign-in stays in this app's own web data on this phone and is
        used only for a post that you share. It can be part of a phone backup. Sign out removes it.
      </Text>
      {session.signedIn ? (
        <Button title="Sign out" disabled={working} onPress={async () => {
          setWorking(true);
          setMessage('Signing out...');
          const r = await signOutInstagram();
          setMessage(r.text);
          setWorking(false);
        }} />
      ) : (
        <Button
          title="Sign in to Instagram"
          disabled={working}
          onPress={() => {
            phase.current = 'start';
            setShown('start');
            setMessage('');
            setOpen(true);
          }}
        />
      )}
      {message ? <Text selectable>{message}</Text> : null}
      <Modal visible={open} animationType="slide" onRequestClose={close}>
        <SafeAreaView style={{ flex: 1 }}>
          <View style={{ padding: 8 }}>
            <Button title={shown === 'signed-in' ? 'Done' : 'Close'} onPress={close} />
          </View>
          <WebView
            source={{ uri: `${origin}/accounts/login/` }}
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
        </SafeAreaView>
      </Modal>
    </View>
  );
}
