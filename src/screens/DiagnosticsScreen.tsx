import * as Application from 'expo-application';
import * as Device from 'expo-device';
import { useCallback, useEffect, useState } from 'react';
import { Button, Platform, ScrollView, Share, StyleSheet, View } from 'react-native';
import { Text, TextInput } from '../ui/Themed';

import { FETCH_METHODS, isInstagramUrl, runAllMethods, type MethodResult } from '../fetchlab/methods';
import { describeAttachment, findInstagramUrls, type ShareRecord } from '../inbox/record';
import { readInbox, type InboxResult } from '../inbox/readInbox';
import { BUILD_TAG } from '../buildInfo';
import { readAppProfile, runGroupProof, type GroupProof } from '../diag/groupProof';
import type { ProfileInfo } from '../diag/profile';
import { touchLog } from '../core/touchRule';
import { buildReport } from '../diag/report';
import { nativeBackground } from '../../modules/tearsheet-background';
import { core } from '../native/core';
import { crumb, crumbTail } from '../native/crumbs';
import { IG_TEST_MARK } from '../native/igTestBuild';
import { diagLines } from '../core/igSession';
import { currentOrigin, igSession, nativePageHost, webviewCookieCount } from '../native/igWeb';
import { diagText, readSignedInPost, safeLine } from '../core/igReader';
import { runSelfTest, selfTestText } from '../native/selfTest';
import NativeSmoke from './NativeSmoke';

// Plain system controls only: this screen is a probe, not the design.
export default function DiagnosticsScreen() {
  const [inbox, setInbox] = useState<InboxResult | null>(null);
  const [url, setUrl] = useState('');
  const [lab, setLab] = useState<MethodResult[]>([]);
  const [labByUrl, setLabByUrl] = useState<Record<string, MethodResult[]>>({});
  const [busy, setBusy] = useState(false);
  const [selfTest, setSelfTest] = useState<string[]>([]);
  const [testing, setTesting] = useState(false);
  const runTest = async () => {
    setTesting(true);
    setSelfTest(['Running...']);
    try {
      const lines = selfTestText(await runSelfTest());
      core.lastSelfTest = lines;
      setSelfTest(lines);
    } finally {
      setTesting(false);
    }
  };
  const [pageLab, setPageLab] = useState<string[]>([]);
  const [proof, setProof] = useState<GroupProof[]>([]);
  const [profile, setProfile] = useState<ProfileInfo | null>(null);

  const refresh = useCallback(async () => {
    try {
      setInbox(await readInbox());
    } catch (e) {
      setInbox({ groups: [], records: [], errors: [String(e)] });
    }
    try {
      setProof(await runGroupProof());
    } catch (e) {
      setProof([]);
    }
    setProfile(await readAppProfile());
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const runLab = async (value: string) => {
    setBusy(true);
    setLab([]);
    try {
      const results = await runAllMethods(value, (u, init) => fetch(u, init), FETCH_METHODS, () => new Promise<void>((r) => setTimeout(r, 3000)));
      setLab(results);
      setLabByUrl((old) => ({ ...old, [value]: results }));
    } finally {
      setBusy(false);
    }
  };

  const shareReport = async () => {
    const text = buildReport({
      build: BUILD_TAG,
      generatedAt: new Date().toISOString(),
      facts: {
        bundleId: Application.applicationId,
        version: Application.nativeApplicationVersion,
        nativeBuild: Application.nativeBuildVersion,
        os: Platform.OS,
        osVersion: Device.osVersion,
        model: Device.modelName,
        totalMemoryBytes: Device.totalMemory,
        groups: inbox?.groups ?? [],
      },
      records: inbox?.records ?? [],
      recordErrors: inbox?.errors ?? [],
      labByUrl,
      groupProof: proof,
      profile,
      extra: {
        paired: core.pairing ? { server: core.pairing.serverUrl, person: core.pairing.personName } : null,
        settings: core.settings,
        catalog: { folders: core.catalog?.folders.length ?? 0, tags: core.catalog?.tags.length ?? 0 },
        lastError: core.lastError,
        selfTest: core.lastSelfTest,
        touchCancels: touchLog.summary(),
        breadcrumbs: crumbTail(60),
        publicPageStepLab: pageLab,
        instagramSignIn: diagLines(await igSession.load(), await webviewCookieCount(), IG_TEST_MARK),
        appGroupLookup: await nativeBackground?.groupReport().then((t) => JSON.parse(t)).catch((e: unknown) => String(e)),
        queue: core.queue.items.map((i) => ({ id: i.id.slice(0, 8), phase: i.phase, status: i.status, retries: i.retries, reason: i.reason, kind: i.meta?.kind, name: i.meta?.name, size: i.meta?.size, group: i.meta?.group, source: i.source.type, linkUrl: i.linkUrl, history: i.history })),
      },
    });
    try {
      await Share.share({ message: text, title: 'TEARSHEET Collector report' });
    } catch (e) {
      setInbox((old) => (old ? { ...old, errors: [...old.errors, 'share failed: ' + String(e)] } : old));
    }
  };

  const truthy = (v: unknown) => (v === null || v === undefined || v === '' ? 'n/a' : String(v));

  return (
    <View style={styles.root}>
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={styles.content}>
        <Text style={styles.title}>Diagnostics</Text>
        <Text selectable>Build: {BUILD_TAG}</Text>
        <Text selectable style={{ fontSize: 10 }}>Breadcrumbs (last 12): {crumbTail(12).join(' // ')}</Text>
        <Button title="Run self-test" disabled={testing} onPress={runTest} />
        {selfTest.map((l, i) => (
          <Text key={i} selectable style={l.startsWith('FAIL') ? styles.error : undefined}>{l}</Text>
        ))}
        <Button title="Share report" onPress={shareReport} />
        <Button title="Reload records" onPress={refresh} />
        <Button
          title="Run fetch lab on all shared Instagram links"
          disabled={busy}
          onPress={async () => {
            const all = [...new Set((inbox?.records ?? []).flatMap((r) => findInstagramUrls(r)))];
            for (const u of all) await runLab(u);
          }}
        />

        <Button
          title="Run the public page step on the last shared Instagram link"
          disabled={busy}
          onPress={async () => {
            // one page load, no sign-in, no request of the script; shows what the page held (counts and words only)
            const fromQueue = core.queue.items.map((i) => i.linkUrl).filter((u): u is string => !!u && isInstagramUrl(u));
            const fromRecords = (inbox?.records ?? []).flatMap((r) => findInstagramUrls(r));
            const url = [...fromRecords, ...fromQueue].pop();
            if (!url) return setPageLab(['no Instagram link found']);
            setPageLab(['running...']);
            const r = await readSignedInPost(url, { host: nativePageHost, origin: currentOrigin(), now: () => Date.now(), log: (l) => crumb(safeLine(l)) }, 'public-page');
            setPageLab([`code=${r.code} step=${r.step} route=${r.route ?? 'none'} items=${r.items} ms=${r.ms}`, diagText(r.diag)]);
          }}
        />
        {pageLab.map((l, i) => (
          <Text key={i} selectable>{l}</Text>
        ))}

        <Text style={styles.heading}>This app</Text>
        <Text selectable>Bundle ID: {truthy(Application.applicationId)}</Text>
        <Text selectable>App Group ID (found at run time): {inbox ? inbox.groups.map((g) => g.groupId).join(', ') || 'none found' : '...'}</Text>
        <Text selectable>Group folder: {inbox ? inbox.groups.map((g) => g.path).join(', ') || 'none' : '...'}</Text>
        <Text selectable>iOS version: {Platform.OS} {truthy(Device.osVersion)}</Text>
        <Text selectable>Device: {truthy(Device.modelName)}</Text>
        <Text selectable>Memory: free = n/a (no API), total = {truthy(Device.totalMemory)} bytes</Text>

        <Text style={styles.heading}>App Group proof</Text>
        {proof.length === 0 ? <Text>No App Group found.</Text> : null}
        {proof.map((p) => (
          <View key={p.groupId} style={styles.card}>
            <Text style={styles.bold} selectable>{p.groupId}</Text>
            <Text selectable>App wrote: {truthy(p.appWrote)} {p.appWriteError ? 'ERROR ' + p.appWriteError : ''}</Text>
            <Text selectable>Extension file: {p.extensionFile ? JSON.stringify(p.extensionFile) : 'not yet (share something to TEARSHEET, then reload)'}</Text>
            {p.extensionFileError ? <Text style={styles.error}>{p.extensionFileError}</Text> : null}
          </View>
        ))}

        <Text style={styles.heading}>Signing profile</Text>
        <Text selectable>
          {profile
            ? profile.present
              ? `expires ${truthy(profile.expirationDate)} (${truthy(profile.daysLeft)} days left), created ${truthy(profile.creationDate)}, team ${truthy(profile.teamName)}`
              : 'no embedded profile' + (profile.error ? ' (' + profile.error + ')' : '')
            : '...'}
        </Text>

        <Text style={styles.heading}>Share records ({inbox ? inbox.records.length : '...'})</Text>
        {inbox?.errors.map((e, i) => (
          <Text key={i} style={styles.error}>{e}</Text>
        ))}
        {inbox?.records.map((r) => (
          <RecordView key={r.id} record={r} onFetch={(u) => { setUrl(u); runLab(u); }} />
        ))}

        <Text style={styles.heading}>Fetch lab</Text>
        <Text>Methods: {FETCH_METHODS.map((m) => m.id).join(', ')}</Text>
        <TextInput
          style={styles.input}
          value={url}
          onChangeText={setUrl}
          placeholder="https://www.instagram.com/p/..."
          autoCapitalize="none"
          autoCorrect={false}
        />
        <Button title={busy ? 'Running...' : 'Run methods'} disabled={busy || !isInstagramUrl(url)} onPress={() => runLab(url)} />
        {lab.map((r) => (
          <View key={r.methodId} style={styles.card}>
            <Text style={styles.bold}>{r.title}</Text>
            <Text selectable>Request: {truthy(r.requestUrl)}</Text>
            <Text>HTTP status: {truthy(r.status)} | bytes: {r.bytes} | pictures: {r.pictureUrls} | videos: {r.videoUrls} | {r.ms} ms</Text>
            {r.error ? <Text style={styles.error}>{r.error}</Text> : null}
          </View>
        ))}
        <NativeSmoke />
      </ScrollView>
    </View>
  );
}

function RecordView({ record, onFetch }: { record: ShareRecord; onFetch: (url: string) => void }) {
  const instagram = findInstagramUrls(record);
  return (
    <View style={styles.card}>
      <Text style={styles.bold} selectable>{record.id}</Text>
      <Text selectable>saved: {record.savedAt} | group: {record.appGroup} | ext: {record.extensionBundleId}</Text>
      {record.items.map((i) => (
        <Text key={i.index} selectable>
          item {i.index}: title={i.title ?? 'n/a'} | contentText={i.contentText ?? 'n/a'} | userInfo=[{(i.userInfoKeys ?? []).join(', ')}]
        </Text>
      ))}
      {record.attachments.map((a, idx) => (
        <Text key={idx} selectable>{describeAttachment(a)}</Text>
      ))}
      {instagram.map((u) => (
        <Button key={u} title={`Fetch lab: ${u.slice(0, 40)}`} onPress={() => onFetch(u)} />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1 },
  content: { padding: 16, gap: 8 },
  title: { fontSize: 28, fontWeight: '700' },
  heading: { fontSize: 18, fontWeight: '600', marginTop: 16 },
  bold: { fontWeight: '600' },
  card: { borderWidth: StyleSheet.hairlineWidth, padding: 8, gap: 4 },
  input: { borderWidth: StyleSheet.hairlineWidth, padding: 8 },
  error: { color: 'red' },
});
