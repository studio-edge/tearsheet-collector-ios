import { StatusBar } from 'expo-status-bar';
import { useCallback, useEffect, useState } from 'react';
import { AppState, Button, PlatformColor, SafeAreaView, StyleSheet, Text, View } from 'react-native';

import { Component, type ReactNode } from 'react';

import { core, type CoreState } from './src/native/core';
import { crumb, installErrorCrumbs, mounted, PROCESS_ID } from './src/native/crumbs';
import { gallery } from './src/native/galleryCore';
import GalleryScreen from './src/screens/GalleryScreen';
import { LinksScreen, PhotosFilesScreen } from './src/screens/ImportScreen';
import DiagnosticsScreen from './src/screens/DiagnosticsScreen';
import QueueScreen from './src/screens/QueueScreen';
import SettingsScreen from './src/screens/SettingsScreen';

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

  useEffect(() => {
    const off = core.subscribe(() => setState({ ...core.state() }));
    core.init().then(async () => {
      try {
        await gallery.init();
      } catch {
        /* the gallery is optional: the queue still runs */
      }
      core.tick();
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

  const run = useCallback(() => {
    core.tick();
  }, []);

  return (
    <SafeAreaView style={styles.root}>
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
