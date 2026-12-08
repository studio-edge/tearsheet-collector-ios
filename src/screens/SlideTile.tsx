// One tile of the selection page. ALWAYS drawn: a neutral placeholder lies under the thumbnail, the number badge, the tick and
// the kind mark do not depend on the thumbnail. A failed thumbnail is asked for again (limited tries, see core/tileState.ts).
import { Image } from 'expo-image';
import { useEffect, useRef, useState } from 'react';
import { Pressable, StyleSheet, View } from 'react-native';

import { initialThumb, nextThumb, thumbCrumb, THUMB_RETRY_DELAY_MS, wantsRetry, type ThumbState } from '../core/tileState';
import { durationText, type SlideRow } from '../core/shareflow';
import { Text } from '../ui/Themed';

interface Props {
  item: SlideRow;
  uri: string | null;
  size: number;
  on: boolean;
  onToggle(): void;
  /** Called once when the tile has a place on the screen (the tile is drawn). */
  onDrawn(slideNo: number): void;
  /** The state of the thumbnail changed (for the crumbs of the Share report). */
  onThumb(slideNo: number, state: ThumbState): void;
}

export default function SlideTile({ item, uri, size, on, onToggle, onDrawn, onThumb }: Props) {
  const [thumb, setThumb] = useState<ThumbState>(() => initialThumb(!!uri));
  const [round, setRound] = useState(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const reported = useRef('');

  useEffect(() => {
    const line = thumbCrumb(item.slideNo, item.slideCount, thumb);
    if (thumb.status !== 'loading' && line !== reported.current) {
      reported.current = line;
      onThumb(item.slideNo, thumb);
    }
    if (wantsRetry(thumb)) {
      timer.current = setTimeout(() => {
        setThumb((s) => nextThumb(s, { type: 'retry' }));
        setRound((r) => r + 1);
      }, THUMB_RETRY_DELAY_MS);
    }
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [thumb.status, thumb.tries]);

  return (
    <Pressable
      onPress={onToggle}
      accessibilityRole="button"
      accessibilityLabel={`slide-tick-${item.slideNo}`}
      testID={`slide-tile-${item.slideNo}-of-${item.slideCount}`}
      accessibilityState={{ selected: on }}
      onLayout={() => onDrawn(item.slideNo)}
      style={[styles.tile, { width: size, height: size }, item.shared ? styles.shared : null]}
    >
      <View style={[StyleSheet.absoluteFill, styles.blank]} />
      {uri && thumb.status !== 'failed' ? (
        <Image
          key={round}
          source={{ uri }}
          style={StyleSheet.absoluteFill}
          contentFit="cover"
          recyclingKey={`${item.id}-${round}`}
          onLoad={() => setThumb((s) => nextThumb(s, { type: 'load' }))}
          onError={(e) => setThumb((s) => nextThumb(s, { type: 'error', text: String((e as { error?: string })?.error ?? '') }))}
        />
      ) : null}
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
}

const styles = StyleSheet.create({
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
});
