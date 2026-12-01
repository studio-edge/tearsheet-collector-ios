import { Button, ScrollView, StyleSheet, View } from 'react-native';
import { Text } from '../ui/Themed';

import { describeItem, historyLines } from '../core/describe';
import type { CoreState } from '../native/core';

export default function QueueScreen({
  state,
  onRun,
  onRetry,
  onRemove,
}: {
  state: CoreState;
  onRun: () => void;
  onRetry: (id: string) => void;
  onRemove: (id: string) => void;
}) {
  const s = state.summary;
  const items = [...state.items].sort((a, b) => b.createdAt - a.createdAt);
  return (
    <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.content}>
      <Text style={styles.title}>Queue</Text>
      {!state.paired ? <Text style={styles.error}>Not paired. Open Settings and pair with your computer.</Text> : <Text>Paired: {state.paired.personName}</Text>}
      {state.authRequired ? <Text style={styles.error}>The phone token is not valid. Pair again in Settings. The queue is kept.</Text> : null}
      <Text>
        {s.total} item(s): {s.queued} waiting, {s.retry} retry, {s.waiting} at the PC, {s.attention} need attention, {s.done} done
      </Text>
      <Button title={state.busy ? 'Working...' : 'Send now'} disabled={state.busy} onPress={onRun} />
      {state.lastError ? <Text style={styles.error}>{state.lastError}</Text> : null}
      {items.length === 0 ? <Text>Nothing here. Share a picture or a link to TEARSHEET.</Text> : null}
      {items.map((it) => {
        const d = describeItem(it);
        return (
          <View key={it.id} style={styles.card}>
            <Text style={styles.bold} numberOfLines={2}>{d.title}</Text>
            <Text style={it.status === 'attention' ? styles.error : undefined}>{d.state}</Text>
            {it.status === 'attention' ? historyLines(it, 4).map((l, i) => <Text key={i} style={styles.small} selectable>{l}</Text>) : null}
            {it.meta?.group ? <Text>Group {it.meta.group.index} of {it.meta.group.count}</Text> : null}
            {it.status === 'attention' ? <Button title="Try again" onPress={() => onRetry(it.id)} /> : null}
            {it.status !== 'done' ? <Button title="Remove" onPress={() => onRemove(it.id)} /> : null}
          </View>
        );
      })}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  content: { padding: 16, gap: 8 },
  title: { fontSize: 28, fontWeight: '700' },
  bold: { fontWeight: '600' },
  card: { borderWidth: StyleSheet.hairlineWidth, padding: 8, gap: 4 },
  error: { color: 'red' },
  small: { fontSize: 11 },
});
