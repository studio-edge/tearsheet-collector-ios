import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Button, Linking, PlatformColor, SafeAreaView, StyleSheet, Text, View } from 'react-native';

import { Component, type ReactNode } from 'react';

import { core, type CoreState } from './src/native/core';
import { crumb, installErrorCrumbs, mounted, PROCESS_ID } from './src/native/crumbs';
import { gallery } from './src/native/galleryCore';
import GalleryScreen from './src/screens/GalleryScreen';
import { LinksScreen, PhotosFilesScreen } from './src/screens/ImportScreen';
import DiagnosticsScreen from './src/screens/DiagnosticsScreen';
import QueueScreen from './src/screens/QueueScreen';
import SettingsScreen from './src/screens/SettingsScreen';
import SharePage from './src/screens/SharePage';
import { IgReaderHost } from './src/native/igWeb';
import { parseShareLink, type ShareLink } from './src/core/shareflow';
import { touchLog } from './src/core/touchRule';

// Plain system controls only: function first, design later (DECISIONS item 4).
type Tab = 'Queue' | 'Gallery' | 'Import' | 'Links' | 'Settings' | 'Diagnostics';
const TABS: Tab[] = ['Queue', 'Gallery', 'Import', 'Links', 'Settings', 'Diagnostics'];

installErrorCrumbs();
crumb('process start (module loaded)');

/** Error boundary at the root: writes the error text and shows it (a plain text, not a white screen). */
class RootBoundary extends Component<{ children: ReactNode }, { error: string | null }> {
  state = { error: null as string | null };
  static getDerivedStateFromError(e: Error) {
    return { error: String(e?.message ?? e) };
  }
  componentDidCatch(e: Error, info: { componentStack?: string | null }) {
    crumb(`BOUNDARY ERROR ${String(e?.message)} ${String(info?.componentStack ?? '').slice(0, 300).replace(/\n/g, ' | ')}`);
  }
  render() {
    return this.state.error ? <Text>Error: {this.state.error}</Text> : this.props.children;
  }
}

export default function App() {
  return (
    <RootBoundary>
      <AppInner />
      <IgReaderHost />
    </RootBoundary>
  );
}

function AppInner() {
  const [tab, setTab] = useState<Tab>('Queue');
  useEffect(() => {
    mounted('App');
    const sub = AppState.addEventListener('change', (s) => crumb(`AppState ${s}`));
    return () => {
      crumb(`UNMOUNT App (process ${PROCESS_ID})`);
      sub.remove();
    };
  }, []);
  useEffect(() => {
    crumb(`tab ${tab}`);
  }, [tab]);
  const [state, setState] = useState<CoreState>(core.state());
  // Round 8: the share page (deep link from the Share Extension, cold start or warm start)
  const [share, setShare] = useState<ShareLink | null>(null);
  const handled = useRef(new Set<string>());
  const startNormal = useCallback(async () => {
    try {
      await gallery.init();
    } catch {
      /* the gallery is optional: the queue still runs */
    }
    core.tick();
  }, []);
  const openShare = useCallback((url: string | null | undefined) => {
    const link = parseShareLink(url);
    if (!link || handled.current.has(link.id)) return false;
    handled.current.add(link.id);
    crumb(`share link ${link.id} src ${link.src}`);
    setShare(link);
    return true;
  }, []);

  useEffect(() => {
    const sub = Linking.addEventListener('url', (e) => {
      core.init().then(() => openShare(e.url));
    });
    return () => sub.remove();
  }, [openShare]);

  useEffect(() => {
    const off = core.subscribe(() => setState({ ...core.state() }));
    core.init().then(async () => {
      // a cold start from a share: show the page first; the gallery and the other queue work wait
      const initial = await Linking.getInitialURL().catch(() => null);
      if (openShare(initial)) return;
      await startNormal();
    });
    const timer = setInterval(() => core.tick(), 20_000);
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'active') core.tick();
    });
    return () => {
      off();
      clearInterval(timer);
      sub.remove();
    };
  }, []);

  // Round 13: every cancelled touch of the app (time, screen name, ms since the touch start); the total and the last 10 go to the Share report
  const onRootTouchStart = useCallback(() => touchLog.start(Date.now()), []);
  const onRootTouchCancel = useCallback((screen: string) => {
    const r = touchLog.cancel(Date.now(), screen);
    crumb(`touch cancelled: screen ${screen}, ${r.ms} ms after the touch start, total ${touchLog.total}`);
  }, []);

  const run = useCallback(() => {
    core.tick();
  }, []);

  if (share) {
    return (
      <SafeAreaView style={styles.root} onTouchStart={onRootTouchStart} onTouchCancel={() => onRootTouchCancel('share')}>
        <StatusBar style="auto" />
        <SharePage
          key={share.id}
          link={share}
          state={state}
          onClose={() => {
            setShare(null);
            startNormal();
          }}
        />
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.root} onTouchStart={onRootTouchStart} onTouchCancel={() => onRootTouchCancel(tab)}>
      <StatusBar style="auto" />
      <View style={styles.tabs}>
        {TABS.map((t) => (
          <View key={t} style={styles.tab}>
            <Button title={tab === t ? `[${t}]` : t} onPress={() => setTab(t)} />
          </View>
        ))}
      </View>
      <View style={styles.body}>
        {tab === 'Queue' ? (
          <QueueScreen state={state} onRun={run} onRetry={(id) => core.queue.retry(id).then(run)} onRemove={(id) => core.queue.remove(id).then(() => setState({ ...core.state() }))} />
        ) : null}
        {tab === 'Gallery' ? <GalleryScreen columns={state.settings.gridColumns} /> : null}
        {tab === 'Import' ? <PhotosFilesScreen state={state} /> : null}
        {tab === 'Links' ? <LinksScreen state={state} /> : null}
        {tab === 'Settings' ? <SettingsScreen state={state} /> : null}
        {tab === 'Diagnostics' ? <DiagnosticsScreen /> : null}
      </View>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: PlatformColor('systemBackground') },
  // two rows of three: a word never breaks in the middle (the labels are plain buttons)
  tabs: { flexDirection: 'row', flexWrap: 'wrap', paddingTop: 4 },
  tab: { width: '33.33%' },
  body: { flex: 1 },
});
