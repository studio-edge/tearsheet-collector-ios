// Round 7: static checks of the "share and forget" wake path (the real wake needs a real iPhone).
import fs from 'fs';
import path from 'path';

const read = (p: string) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

describe('share and forget wake path (source rules)', () => {
  const kick = read('targets/share/BackgroundKick.swift');

  it('the kick is a download task of a background session (data tasks are not allowed there)', () => {
    expect(kick).toMatch(/URLSessionConfiguration\.background\(withIdentifier:/);
    expect(kick).toMatch(/session\.downloadTask\(with:/);
    expect(kick).not.toMatch(/dataTask\(/);
  });

  it('the session is configured to launch the app and uses the App Group container', () => {
    expect(kick).toMatch(/sharedContainerIdentifier = group\.id/);
    expect(kick).toMatch(/sessionSendsLaunchEvents = true/);
    expect(kick).toMatch(/isDiscretionary = false/);
  });

  it('the extension session has its own identifier and is kept alive after fire() returns', () => {
    expect(kick).toMatch(/bundleIdentifier \?\? "extension"\) \+ "\.kick"/);
    expect(kick).toMatch(/keep\.append\(session\)/);
  });

  it('the app wakes through the Expo subscriber and logs the wake', () => {
    const cfg = JSON.parse(read('modules/tearsheet-background/expo-module.config.json'));
    expect(cfg.apple.appDelegateSubscribers).toContain('TearsheetBackgroundAppDelegate');
    const del = read('modules/tearsheet-background/ios/TearsheetBackgroundAppDelegate.swift');
    expect(del).toMatch(/handleEventsForBackgroundURLSession/);
    expect(del).toMatch(/iOS relaunch for session/);
  });

  it('the app can see the end of a kick task (log line) and probes the kick sessions', () => {
    const bg = read('modules/tearsheet-background/ios/TSBackground.swift');
    expect(bg).toMatch(/kick task ended in the app/);
    expect(bg).toMatch(/func probeKickSessions/);
  });

  it('round 8: the extension opens the app with the share link and tries three methods in order, each logged', () => {
    const opener = read('targets/share/AppOpener.swift');
    const view = read('targets/share/ShareViewController.swift');
    for (const m of ['m1 responder UIApplication.open', 'm2 responder openURL:', 'm3 extensionContext.open']) expect(opener).toContain(m);
    // order of the calls: m1, then m2 (goMethod2), then m3 (called at the end of method2)
    expect(opener).toMatch(/method2\(\)\s*
\s*\}/);
    expect(opener).toMatch(/\{ method3\(\) \}/);
    expect(opener).toMatch(/BackgroundKick\.appendLog/);
    expect(view).toMatch(/tearsheetcollector/);
    expect(view).toMatch(/AppOpener\.open\(/);
    expect(view).toMatch(/Saved\. Open TEARSHEET Collector to send\./);
    // the scheme of the link is the scheme of the app
    expect(JSON.parse(read('app.json')).expo.scheme).toBe('tearsheetcollector');
  });
});
