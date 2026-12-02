// Round 8: the page that opens after a share ("Downloading from Instagram" ... then back to the source app).
import { useEffect, useRef, useState } from 'react';
import { Button, Linking, PlatformColor, StyleSheet, Text, View } from 'react-native';

import { returnUrl, shareProgress, sourceName, type ShareLink } from '../core/shareflow';
import { core, type CoreState } from '../native/core';
import { crumb } from '../native/crumbs';

interface Props {
  link: ShareLink;
  state: CoreState;
  /** Leave the page (to the queue). */
  onClose: () => void;
}

export default function SharePage({ link, state, onClose }: Props) {
  const startedAt = useRef(Date.now());
  const [returned, setReturned] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const progress = shareProgress(state.items, link.id, link.src, !!state.paired);
  const target = returnUrl(link.src);

  useEffect(() => {
    crumb(`share page: start ${link.id} src ${link.src}`);
    if (state.paired) core.runShare(link.id).catch((e) => crumb(`share page: run error ${String(e)}`));
    const t = setInterval(() => setElapsed(Date.now() - startedAt.current), 500);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [link.id]);

  const goBack = () => {
    if (!target) return;
    crumb(`share page: back to ${link.src} after ${Date.now() - startedAt.current} ms`);
    Linking.openURL(target).catch((e) => crumb(`share page: back failed ${String(e)}`));
    onClose();
  };

  // success: show the full bar for a moment, then go back by itself (when the source is known)
  useEffect(() => {
    if (progress.state !== 'done' || returned) return;
    crumb(`share page: done after ${Date.now() - startedAt.current} ms`);
    setReturned(true);
    if (!target) return;
    const t = setTimeout(goBack, 600);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [progress.state]);

  const retrying = progress.state === 'working' && elapsed > 20_000 && progress.detail.includes('trying again');
  const showButtons = progress.state === 'attention' || retrying;

  return (
    <View style={styles.root} testID="share-page" accessibilityLabel="share-page">
      <Text style={styles.title} accessibilityLabel={`share-title ${progress.title}`}>
        {progress.title}
      </Text>
      <View style={styles.track} accessibilityLabel={`share-progress ${Math.round(progress.fraction * 100)} percent`}>
        <View style={[styles.fill, { width: `${Math.round(progress.fraction * 100)}%` }, progress.state === 'attention' ? styles.bad : null]} />
      </View>
      <Text style={styles.detail}>{progress.state === 'attention' ? progress.reason : progress.detail}</Text>

      {progress.state === 'attention' && !state.paired ? <Button title="Open the queue" onPress={onClose} /> : null}
      {showButtons && state.paired ? (
        <View style={styles.buttons}>
          {target ? <Button title={`Back to ${sourceName(link.src)}`} onPress={goBack} /> : null}
          <Button
            title="Try again"
            onPress={() => {
              const mine = state.items.filter((i) => i.recordDir?.endsWith('/' + link.id) && i.status === 'attention');
              Promise.all(mine.map((i) => core.queue.retry(i.id))).then(() => core.runShare(link.id));
            }}
          />
          <Button title="Open the queue" onPress={onClose} />
        </View>
      ) : null}
      {progress.state === 'done' && !target ? <Button title="Done" onPress={onClose} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, justifyContent: 'center', padding: 28, gap: 16 },
  title: { fontSize: 24, fontWeight: '600', textAlign: 'center', color: PlatformColor('label') },
  track: { height: 10, borderRadius: 5, backgroundColor: PlatformColor('systemGray5'), overflow: 'hidden' },
  fill: { height: 10, backgroundColor: PlatformColor('systemBlue') },
  bad: { backgroundColor: PlatformColor('systemOrange') },
  detail: { fontSize: 15, textAlign: 'center', color: PlatformColor('secondaryLabel') },
  buttons: { gap: 8 },
});
