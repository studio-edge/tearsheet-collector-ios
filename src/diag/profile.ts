// Reads the signing profile (embedded.mobileprovision) text. Pure code: no native module.

export interface ProfileInfo {
  present: boolean;
  name?: string;
  teamName?: string;
  creationDate?: string;
  expirationDate?: string;
  daysLeft?: number;
  groups?: string[];
  error?: string;
}

function tagValue(xml: string, key: string, tag: string): string | undefined {
  const re = new RegExp(`<key>${key}</key>\\s*<${tag}>([^<]*)</${tag}>`);
  return re.exec(xml)?.[1];
}

/** `text` = the raw file decoded as Latin-1 (the plist sits inside a binary wrapper). */
export function parseProfile(text: string, now: Date = new Date()): ProfileInfo {
  const start = text.indexOf('<?xml');
  const end = text.indexOf('</plist>');
  if (start < 0 || end < 0) return { present: false };
  const xml = text.slice(start, end + 8);
  const expirationDate = tagValue(xml, 'ExpirationDate', 'date');
  const info: ProfileInfo = {
    present: true,
    name: tagValue(xml, 'Name', 'string'),
    teamName: tagValue(xml, 'TeamName', 'string'),
    creationDate: tagValue(xml, 'CreationDate', 'date'),
    expirationDate,
  };
  if (expirationDate) {
    const ms = Date.parse(expirationDate) - now.getTime();
    if (!Number.isNaN(ms)) info.daysLeft = Math.round((ms / 86_400_000) * 10) / 10;
  }
  const groupsBlock = /<key>com\.apple\.security\.application-groups<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(xml)?.[1];
  if (groupsBlock) info.groups = [...groupsBlock.matchAll(/<string>([^<]*)<\/string>/g)].map((m) => m[1]);
  return info;
}

/** Bytes to Latin-1 text (no TextDecoder needed; works on Hermes). */
export function bytesToLatin1(bytes: Uint8Array): string {
  let out = '';
  const chunk = 8192;
  for (let i = 0; i < bytes.length; i += chunk) {
    out += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return out;
}
