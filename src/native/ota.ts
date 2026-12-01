// Over-the-air updates (expo-updates): linked in the build, OFF by default.
// The address is a setting; it is applied at run time with setUpdateURLAndRequestHeadersOverride
// (needs "disableAntiBrickingMeasures" in app.json). Nothing is fetched unless the switch is on.
import * as Updates from 'expo-updates';

export function otaFacts(): Record<string, string> {
  return {
    isEnabled: String(Updates.isEnabled),
    runtimeVersion: String(Updates.runtimeVersion ?? ''),
    updateId: String(Updates.updateId ?? 'embedded'),
    channel: String(Updates.channel ?? ''),
  };
}

export function applyOta(enabled: boolean, url: string): string {
  try {
    if (!enabled || !url) {
      Updates.setUpdateURLAndRequestHeadersOverride(null);
      return 'OTA off';
    }
    Updates.setUpdateURLAndRequestHeadersOverride({ updateUrl: url, requestHeaders: {} });
    return `OTA address set: ${url}`;
  } catch (e) {
    return `OTA not applied: ${String((e as Error)?.message ?? e)}`;
  }
}
