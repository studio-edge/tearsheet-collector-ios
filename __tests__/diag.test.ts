import { bytesToLatin1, parseProfile } from '../src/diag/profile';
import { buildReport } from '../src/diag/report';

const profile = `\u0001\u0002binary<?xml version="1.0"?><plist><dict>
<key>CreationDate</key><date>2026-12-01T10:00:00Z</date>
<key>ExpirationDate</key><date>2026-12-08T10:00:00Z</date>
<key>Name</key><string>iOS Team Provisioning Profile</string>
<key>TeamName</key><string>Some Person</string>
<key>Entitlements</key><dict><key>com.apple.security.application-groups</key><array><string>group.a.b</string></array></dict>
</dict></plist>\u0003tail`;

describe('parseProfile', () => {
  it('reads dates, name and groups', () => {
    const p = parseProfile(profile, new Date('2026-12-02T10:00:00Z'));
    expect(p.present).toBe(true);
    expect(p.expirationDate).toBe('2026-12-08T10:00:00Z');
    expect(p.daysLeft).toBe(6);
    expect(p.groups).toEqual(['group.a.b']);
    expect(p.name).toBe('iOS Team Provisioning Profile');
  });
  it('says not present without a plist', () => {
    expect(parseProfile('nothing').present).toBe(false);
  });
  it('converts bytes to latin1', () => {
    expect(bytesToLatin1(new Uint8Array([72, 105, 233]))).toBe('Hié');
  });
});

describe('buildReport', () => {
  it('has all sections', () => {
    const t = buildReport({
      build: 'build-1',
      generatedAt: '2026-12-01T00:00:00Z',
      facts: { os: 'ios' },
      records: [],
      recordErrors: ['x'],
      labByUrl: {},
      groupProof: [],
      profile: { present: false },
    });
    for (const h of ['== facts ==', '== signing profile', '== App Group proof', '== share records (0)', '== fetch lab']) {
      expect(t).toContain(h);
    }
    expect(t).toContain('record error: x');
  });
});
