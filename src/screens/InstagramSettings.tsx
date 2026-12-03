// Settings -> Instagram (round 10, B82): the sign-in that he types himself in Instagram's own page.
// The sign-in view (IgSignInModal) has NO injected script and NO message handler. The password and the session stay in WebKit.
import { useState } from 'react';
import { Button, View } from 'react-native';
import { Text } from '../ui/Themed';

import { sessionLabel } from '../core/igSession';
import { confirmSignedIn, signOutInstagram, useIgSession } from '../native/igWeb';
import IgSignInModal from './IgSignInModal';
import { s } from './parts';

export default function InstagramSettings() {
  const session = useIgSession();
  const [open, setOpen] = useState(false);
  const [message, setMessage] = useState('');
  const [working, setWorking] = useState(false);

  const closed = async (left: boolean) => {
    setOpen(false);
    if (!left) return setMessage('The sign-in was not completed.');
    setWorking(true);
    setMessage('Checking the sign-in...');
    const ok = await confirmSignedIn();
    setMessage(ok ? 'Signed in.' : 'The sign-in was not completed.');
    setWorking(false);
  };

  return (
    <View style={{ gap: 6 }}>
      <Text style={s.heading}>Instagram</Text>
      <Text selectable accessibilityLabel={`ig-state ${sessionLabel(session)}`}>{sessionLabel(session)}</Text>
      <Text>
        Some posts are given only to a signed-in viewer. You sign in on Instagram's own page. The app does not see your password. The sign-in stays in this app's own web data on this phone and is
        used only for a post that you share. It can be part of a phone backup. Sign out removes it.
      </Text>
      {session.signedIn ? (
        <Button
          title="Sign out"
          disabled={working}
          onPress={async () => {
            setWorking(true);
            setMessage('Signing out...');
            const r = await signOutInstagram();
            setMessage(r.text);
            setWorking(false);
          }}
        />
      ) : (
        <Button title="Sign in to Instagram" disabled={working} onPress={() => { setMessage(''); setOpen(true); }} />
      )}
      {message ? <Text selectable accessibilityLabel={`ig-message ${message}`}>{message}</Text> : null}
      <IgSignInModal visible={open} onClose={closed} />
    </View>
  );
}
