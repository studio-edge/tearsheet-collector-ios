// Round 8 and 9: the page that opens after a share. Selection (what to take, folder, tags), then the progress
// ("Downloading from Instagram"), then back to the source app as soon as the files are on the phone. The upload runs on.
import { Image } from 'expo-image';
import { useEffect, useRef, useState } from 'react';
import { AppState, Button, FlatList, Pressable, StyleSheet, useWindowDimensions, View } from 'react-native';

import { itemsOfRecord, needsIgSignIn, saveButtonText, selectionText, shareProgress, slideRows, sourceName, toggled, durationText, type ShareLink, type SlideRow } from '../core/shareflow';
import { core, type CoreState } from '../native/core';
import { crumb } from '../native/crumbs';
import { postRefFromUrl } from '../core/igParse';
import { outcomeText, type ReaderCode } from '../core/igReader';
import { confirmSignedIn } from '../native/igWeb';
import IgOfferButton from './IgOfferButton';
import IgSignInModal from './IgSignInModal';
import { returnToSource } from '../native/returnApp';
import { Text } from '../ui/Themed';
import { DetailsFields, fieldsFromDetails, detailsFromFields, type FieldsValue } from './parts';

interface Props {
  link: ShareLink;
  state: CoreState;
  /** Leave the page (to the queue). */
  onClose: () => void;
}

type Phase = 'reading' | 'select' | 'saving' | 'signin';

/** The path of a post address (for the security check view: the post page leads to the check). */
function postPath(url: string | null): string | null {
  const ref = url ? postRefFromUrl(url) : null;
  return ref ? `/${ref.kind}/${ref.code}/` : null;
}

const GAP = 6;
const COLUMNS = 3;

export default function SharePage({ link, state, onClose }: Props) {
  const startedAt = useRef(Date.now());
  const [phase, setPhase] = useState<Phase>('reading');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [fields, setFields] = useState<FieldsValue>(() => fieldsFromDetails({ folderId: state.settings.lastFolderId, folderPath: state.settings.lastFolderPath }));
  const [returned, setReturned] = useState<string | null | 'none'>('none');
  const [returning, setReturning] = useState(false);
  const progress = shareProgress(state.items, link.id, link.src, !!state.paired);
  // not memoised: the queue changes its items in place (the array keeps its identity)
  const rows = slideRows(state.items, link.id);
  const { width } = useWindowDimensions();
  const tile = Math.floor((width - 24 - GAP * (COLUMNS - 1)) / COLUMNS);
  const name = sourceName(link.src, link.host);
  const firstItem = itemsOfRecord(state.items, link.id)[0];
  const sourceLink = firstItem?.linkUrl ?? firstItem?.pending?.pageUrl ?? null;
  const goneBack = useRef(false);
  const bgTask = useRef<number | null>(null);
  const endTask = () => {
    const t = bgTask.current;
    bgTask.current = null;
    if (t !== null) void core.endBackground(t);
  };
  const savedOnce = useRef(false);
  const [signCode, setSignCode] = useState<ReaderCode | null>(null);
  const [signOpen, setSignOpen] = useState(false);
  const [signNote, setSignNote] = useState('');

  /** After the items are resolved: the sign-in page (Instagram needs it), the save at once, or the selection page. */
  const afterPrepare = () => {
    const items = itemsOfRecord(core.queue.items, link.id);
    const need = needsIgSignIn(core.queue.items, link.id);
    if (need) {
      crumb(`share page: Instagram sign-in needed (${need}) after ${Date.now() - startedAt.current} ms`);
      setSignCode(need);
      setPhase('signin');
      return;
    }
    crumb(`share page: ${items.length} item(s) to choose from after ${Date.now() - startedAt.current} ms`);
    if (core.settings.saveWithoutAsking || items.length === 0) {
      void startSave(items.map((i) => i.id), {});
    } else {
      setSelected(new Set(items.map((i) => i.id)));
      setPhase('select');
    }
  };

  /** Opens the sign-in view once (touch down and touch up both call this; the second call does nothing). */
  const signOpenRef = useRef(false);
  const openSignIn = (source: 'press-in' | 'press') => {
    if (signOpenRef.current) return;
    signOpenRef.current = true;
    crumb(`share page: sign-in view opens by ${source}`);
    setSignOpen(true);
  };

  /** The sign-in view closed: if he is signed in, the SAME share goes on (the post is read again, once). */
  const signInClosed = async (left: boolean) => {
    setSignOpen(false);
    signOpenRef.current = false;
    if (!left) return setSignNote('The sign-in was not completed.');
    setSignNote('Checking the sign-in...');
    const ok = await confirmSignedIn();
    if (!ok) return setSignNote('The sign-in was not completed.');
    setSignNote('');
    setPhase('reading');
    await core.continueShare(link.id);
    afterPrepare();
  };

  // 1. read the share: new records, links resolved (no download yet)
  useEffect(() => {
    crumb(`share page: start ${link.id} src ${link.src} host ${link.host ?? '-'}`);
    if (!state.paired) return;
    let alive = true;
    core
      .prepareShare(link.id)
      .then(() => alive && afterPrepare())
      .catch((e) => crumb(`share page: prepare error ${String(e)}`));
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [link.id]);

  // the hold of the items lasts while this page is open
  useEffect(() => {
    if (phase !== 'select') return;
    const t = setInterval(() => core.keepHold(link.id), 20_000);
    return () => clearInterval(t);
  }, [phase, link.id]);

  const startSave = async (ids: string[], details: Parameters<typeof core.saveShare>[2]) => {
    if (savedOnce.current) return;
    savedOnce.current = true;
    crumb(`share page: Save ${ids.length} after ${Date.now() - startedAt.current} ms`);
    setPhase('saving');
    if (ids.length === 0 && !core.settings.saveWithoutAsking) {
      await core.cancelShare(link.id);
      await goBack();
      return;
    }
    await core.saveShare(link.id, ids, details);
    // the work goes on after the page went back: ask iOS for more run time (about 30 s)
    void core.runShare(link.id).catch((e) => crumb(`share page: run error ${String(e)}`));
  };

  const goBack = async () => {
    if (goneBack.current) return;
    goneBack.current = true;
    setReturning(true);
    const task = await core.beginBackground('share-finish');
    bgTask.current = task;
    // the task ends when the uploads end (effect below); this timer is only the last limit, before iOS ends it by force
    setTimeout(() => endTask(), 25_000);
    const how = await returnToSource(link.host, link.src, sourceLink);
    crumb(`share page: back to the source app by ${how ?? 'no method'} after ${Date.now() - startedAt.current} ms`);
    setReturned(how);
    setReturning(false);
  };

  // Round 12: the background task of this page ends when every file is sent to the PC (it was ended by force after 30 s before)
  useEffect(() => {
    if (progress.allSent) endTask();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [progress.allSent]);

  // 3. the files are on the phone: go back at once (the upload runs on in the background)
  useEffect(() => {
    if (phase !== 'saving' || !progress.onPhone || goneBack.current) return;
    crumb(`share page: files on the phone after ${Date.now() - startedAt.current} ms`);
    void goBack();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, progress.onPhone]);

  const pct = Math.round(progress.fraction * 100);
  const attention = progress.state === 'attention';

  // ---- the selection page ----
  if (phase === 'select') {
    const total = rows.length;
    const count = selected.size;
    const sharedRow = Math.max(0, Math.floor(rows.findIndex((r) => r.shared) / COLUMNS));
    const renderTile = ({ item }: { item: SlideRow }) => {
      const on = selected.has(item.id);
      const uri = item.preview ? (item.previewIsPath ? 'file://' + core.queue.resolvePath(item.preview).replace(/^file:\/\//, '') : item.preview) : null;
      return (
        <Pressable
          onPress={() => setSelected((s) => toggled(s, item.id))}
          accessibilityRole="button"
          accessibilityLabel={`slide-tick-${item.slideNo}`}
          accessibilityState={{ selected: on }}
          style={[styles.tile, { width: tile, height: tile }, item.shared ? styles.shared : null]}
        >
          {uri ? <Image source={{ uri }} style={StyleSheet.absoluteFill} contentFit="cover" recyclingKey={item.id} /> : <View style={[StyleSheet.absoluteFill, styles.blank]} />}
          {!on ? <View style={[StyleSheet.absoluteFill, styles.dim]} /> : null}
          <View style={[styles.tick, on ? styles.tickOn : null]}>
            <Text style={styles.tickText}>{on ? '✓' : ''}</Text>
          </View>
          {item.kind === 'video' ? (
            <View style={styles.videoMark}>
              <Text style={styles.videoText}>{'▶ ' + durationText(item.duration)}</Text>
            </View>
          ) : null}
          <View style={styles.number}>
            <Text style={styles.videoText}>{item.slideCount > 1 ? `${item.slideNo}/${item.slideCount}` : item.kind === 'link' ? 'link' : ''}</Text>
          </View>
        </Pressable>
      );
    };
    return (
      <View style={styles.root} testID="share-select" accessibilityLabel="share-select">
        <Text style={styles.heading}>{`Share from ${name}`}</Text>
        <View style={styles.row}>
          <Button title="Select all" onPress={() => setSelected(new Set(rows.map((r) => r.id)))} />
          <Button title="Select none" onPress={() => setSelected(new Set())} />
          <Text accessibilityLabel={`selected-count ${count} of ${total}`}>{selectionText(count, total)}</Text>
        </View>
        <FlatList
          data={rows}
          keyExtractor={(r) => r.id}
          numColumns={COLUMNS}
          renderItem={renderTile}
          columnWrapperStyle={{ gap: GAP }}
          contentContainerStyle={{ gap: GAP }}
          style={styles.grid}
          getItemLayout={(_, index) => ({ length: tile + GAP, offset: (tile + GAP) * Math.floor(index / COLUMNS), index })}
          initialScrollIndex={sharedRow * COLUMNS < rows.length ? sharedRow * COLUMNS : 0}
          initialNumToRender={12}
          ListFooterComponent={
            <View style={{ paddingVertical: 8 }}>
              <DetailsFields value={fields} onChange={setFields} catalog={state.catalogFolders || state.catalogTags ? core.catalog : null} show={{ folder: true, tags: true, rating: false, notes: false }} />
            </View>
          }
        />
        <View style={styles.buttons}>
          <Button title={saveButtonText(count)} disabled={count === 0} onPress={() => void startSave([...selected], detailsFromFields(fields))} />
          <Button title="Cancel" onPress={() => void (async () => { savedOnce.current = true; await core.cancelShare(link.id); await goBack(); })()} />
        </View>
      </View>
    );
  }

  // ---- Instagram needs the sign-in ----
  if (phase === 'signin' && signCode) {
    return (
      <View style={styles.center} testID="share-signin" accessibilityLabel="share-signin">
        <Text style={styles.title}>{signCode === 'challenge' ? 'Instagram asks for a check' : 'Instagram needs your sign-in'}</Text>
        <Text style={styles.detail}>{outcomeText(signCode)}</Text>
        {signNote ? <Text style={styles.detail}>{signNote}</Text> : null}
        <View style={styles.buttons}>
          <IgOfferButton
            log={crumb}
            appState={() => String(AppState.currentState)}
            onOpen={openSignIn}
            onShown={(l) => crumb(`share page: offer shown, button x=${Math.round(l.x)} y=${Math.round(l.y)} w=${Math.round(l.width)} h=${Math.round(l.height)}, app ${String(AppState.currentState)}, ${Date.now() - startedAt.current} ms after the page start`)}
          />
          <Button title="Cancel" onPress={() => void (async () => { savedOnce.current = true; await core.cancelShare(link.id); await goBack(); })()} />
        </View>
        <IgSignInModal inline visible={signOpen} startPath={signCode === 'challenge' ? (postPath(sourceLink) ?? '/') : undefined} onClose={signInClosed} />
      </View>
    );
  }

  // ---- reading and saving ----
  const finished = progress.state === 'done';
  return (
    <View style={styles.center} testID="share-page" accessibilityLabel="share-page">
      <Text style={styles.title} accessibilityLabel={`share-title ${phase === 'reading' ? 'Reading the share' : progress.title}`}>
        {phase === 'reading' && !attention ? (link.src === 'instagram' ? 'Reading the post' : 'Reading the share') : progress.title}
      </Text>
      <View style={styles.track} accessibilityLabel={`share-progress ${pct} percent`}>
        <View style={[styles.fill, { width: `${phase === 'reading' ? 5 : pct}%` }, attention ? styles.bad : null]} />
      </View>
      <Text style={styles.detail}>{attention ? progress.reason : progress.detail}</Text>

      {finished && returned === 'none' && returning ? <Text style={styles.detail}>Going back...</Text> : null}
      {finished && returned === null ? (
        <Text style={styles.detail}>{'Could not go back by itself. Use the mark at the top left of the screen (◀ ' + name + ') to go back.'}</Text>
      ) : null}
      {progress.retrying && !attention ? (
        // Round 12: while an item tries again the page does not trap him: he can go back to the source app, the item goes on in the queue
        <View style={styles.buttons}>
          <Button title={`Back to ${name}`} onPress={() => void goBack()} />
          <Button title="Open the queue" onPress={onClose} />
        </View>
      ) : null}
      {attention && !state.paired ? <Button title="Open the queue" onPress={onClose} /> : null}
      {attention && state.paired ? (
        <View style={styles.buttons}>
          <Button title={`Back to ${name}`} onPress={() => void goBack()} />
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
      {finished ? <Button title="Done" onPress={onClose} /> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, padding: 12, gap: 8 },
  center: { flex: 1, justifyContent: 'center', padding: 28, gap: 16 },
  heading: { fontSize: 20, fontWeight: '600' },
  row: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 },
  grid: { flex: 1 },
  buttons: { gap: 8 },
  tile: { borderRadius: 6, overflow: 'hidden', backgroundColor: '#8884' },
  shared: { borderWidth: 3, borderColor: '#007aff' },
  blank: { backgroundColor: '#8886' },
  dim: { backgroundColor: '#000a' },
  tick: { position: 'absolute', top: 6, right: 6, width: 26, height: 26, borderRadius: 13, borderWidth: 2, borderColor: '#fff', alignItems: 'center', justifyContent: 'center', backgroundColor: '#0006' },
  tickOn: { backgroundColor: '#007aff' },
  tickText: { color: '#fff', fontSize: 16, fontWeight: '700' },
  videoMark: { position: 'absolute', left: 6, bottom: 6, backgroundColor: '#000a', borderRadius: 4, paddingHorizontal: 5 },
  number: { position: 'absolute', right: 6, bottom: 6, backgroundColor: '#000a', borderRadius: 4, paddingHorizontal: 5 },
  videoText: { color: '#fff', fontSize: 12 },
  title: { fontSize: 24, fontWeight: '600', textAlign: 'center' },
  track: { height: 10, borderRadius: 5, backgroundColor: '#8883', overflow: 'hidden' },
  fill: { height: 10, backgroundColor: '#007aff' },
  bad: { backgroundColor: '#ff9500' },
  detail: { fontSize: 15, textAlign: 'center', opacity: 0.7 },
});
