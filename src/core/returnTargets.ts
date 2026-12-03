// Round 9 (R8): which way brings the person back to the app he shared from. Pure logic (no native calls), tested with Jest.
// iOS has no official "back to the app before" call. Methods, tried in order, each answer logged:
//   ls   = the application workspace opens the host app by its bundle id (private, unofficial)
//   sbs  = the SpringBoard services launch call (private, unofficial)
//   scheme = the URL scheme of the app from the table below (public)
// A wrong target is worse than no return: never a scheme of another app, never a new browser tab.

/** Bundle id -> URL scheme that brings the app to the front. `null` = the app is known, no scheme (Safari: a scheme would open a new tab). */
export const RETURN_SCHEMES: Record<string, string | null> = {
  'com.burbn.instagram': 'instagram://app',
  'com.atebits.Tweetie2': 'twitter://',
  'com.burbn.barcelona': 'barcelona://',
  'pinterest': 'pinterest://',
  'com.google.ios.youtube': 'youtube://',
  'com.zhiliaoapp.musically': 'snssdk1233://',
  'com.reddit.Reddit': 'reddit://',
  'com.adobe.behance': 'behance://',
  'com.google.chrome.ios': 'googlechrome://',
  'com.apple.mobileslideshow': 'photos-redirect://',
  'com.apple.DocumentsApp': 'shareddocuments://',
  'com.apple.mobilesafari': null,
  'com.apple.MobileSMS': 'sms://',
  'com.apple.mobilemail': 'message://',
  'com.apple.mobilenotes': 'mobilenotes://',
  'ph.telegra.Telegraph': 'tg://',
  'net.whatsapp.WhatsApp': 'whatsapp://',
  'com.facebook.Facebook': 'fb://',
  'com.linkedin.LinkedIn': 'linkedin://',
  'com.vimeo': 'vimeo://',
};

export type ReturnStep = { method: 'ls' | 'sbs'; bundleId: string } | { method: 'scheme'; url: string };

export interface ReturnPlan {
  steps: ReturnStep[];
  /** Why this plan (for the log). */
  reason: string;
}

const BUNDLE_OK = /^[A-Za-z0-9][A-Za-z0-9.\-_]{2,120}$/;

export function validBundleId(id: string | null | undefined): id is string {
  return !!id && BUNDLE_OK.test(id);
}

/** Where the link points, when the host app is not known: only domains of apps that share their own links. */
export function schemeFromDomain(link: string | undefined | null): string | null {
  if (!link) return null;
  const m = /^https?:\/\/(?:[a-z0-9-]+\.)*([a-z0-9-]+\.[a-z]+)(?:[/?#]|$)/i.exec(link.trim());
  const host = m?.[1]?.toLowerCase();
  if (host === 'x.com' || host === 'twitter.com') return RETURN_SCHEMES['com.atebits.Tweetie2'];
  if (host === 'instagram.com') return RETURN_SCHEMES['com.burbn.instagram'];
  if (host === 'threads.net') return RETURN_SCHEMES['com.burbn.barcelona'];
  return null;
}

/**
 * The plan. `host` = bundle id from the Share Extension (may be missing), `src` = the old hint (instagram, photos, other),
 * `link` = the shared link when there is one.
 */
export function planReturn(host: string | null | undefined, src: string, link?: string | null): ReturnPlan {
  if (validBundleId(host)) {
    const steps: ReturnStep[] = [
      { method: 'ls', bundleId: host },
      { method: 'sbs', bundleId: host },
    ];
    const scheme = RETURN_SCHEMES[host];
    if (typeof scheme === 'string') steps.push({ method: 'scheme', url: scheme });
    return { steps, reason: `host app ${host}${scheme === undefined ? ' (not in the table)' : scheme === null ? ' (no scheme: a scheme would open a new tab)' : ''}` };
  }
  // The host is not known: only the two hints that worked before, plus the own links of X, Instagram and Threads.
  const fromLink = schemeFromDomain(link);
  if (src === 'instagram') return { steps: [{ method: 'scheme', url: RETURN_SCHEMES['com.burbn.instagram'] as string }], reason: 'host unknown; an instagram.com link' };
  if (src === 'photos') return { steps: [{ method: 'scheme', url: RETURN_SCHEMES['com.apple.mobileslideshow'] as string }], reason: 'host unknown; picture files' };
  if (fromLink) return { steps: [{ method: 'scheme', url: fromLink }], reason: 'host unknown; by the domain of the link' };
  return { steps: [], reason: 'host unknown and no safe guess' };
}
