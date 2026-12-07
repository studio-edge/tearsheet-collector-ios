// Instagram post page parser, plain JavaScript with no import, no DOM and no browser object.
// It is copied from the desktop extension parser (extension/lib/instagram.js: mediaFromPageBlocks, mediaOf, parsePost,
// leafOf, shortcodeToMediaId, requestHeaders) and made smaller. ONE source: scripts/gen-ig-inject.mjs pastes this file
// (without the word "export") into the script that runs INSIDE the page (src/core/igInjected.generated.ts), and the app
// code and the Jest tests import it as a module. A test proves that both give the same output.
// Rules of this file: function declarations only, no import, no optional catch binding needed, one name per function.
var IG_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

export function isInstagramHost(hostname) {
  return /(^|\.)instagram\.com$/i.test(hostname || '');
}

/** The post code and kind of a post address (/p/, /reel/, /reels/, /tv/), or null. */
export function postRefFromUrl(url) {
  var u;
  try {
    u = new URL(url, 'https://www.instagram.com/');
  } catch (e) {
    return null;
  }
  var m = /\/(p|reel|reels|tv)\/([A-Za-z0-9_-]{5,})(?:\/|$)/.exec(u.pathname);
  return m ? { kind: m[1] === 'reels' ? 'reel' : m[1], code: m[2] } : null;
}

/** The numeric media id of a post code (the first 11 characters, base 64), as a decimal string; null for a foreign character. */
export function shortcodeToMediaId(code) {
  var id = 0n;
  var s = String(code).slice(0, 11);
  for (var i = 0; i < s.length; i++) {
    var k = IG_ALPHABET.indexOf(s.charAt(i));
    if (k < 0) return null;
    id = id * 64n + BigInt(k);
  }
  return id.toString();
}

function igArea(c) {
  return (Number(c && c.width) || Number(c && c.config_width) || 0) * (Number(c && c.height) || Number(c && c.config_height) || 0);
}
function igWidest(list) {
  if (!Array.isArray(list)) return null;
  var ok = list.filter(function (c) {
    return c && (c.url || c.src);
  });
  ok.sort(function (a, b) {
    return igArea(b) - igArea(a);
  });
  return ok[0] || null;
}

/** One slide of a media object: { kind: 'image' | 'video' | 'video-unreadable', url, width, height, poster, duration } or null. */
export function leafOf(m) {
  if (!m || typeof m !== 'object') return null;
  var pic = igWidest(m.image_versions2 && m.image_versions2.candidates) || igWidest(m.display_resources);
  var picUrl = (pic && (pic.url || pic.src)) || m.display_url || null;
  var vid = igWidest(m.video_versions);
  var vidUrl = (vid && vid.url) || m.video_url || null;
  var isVideo = m.media_type === 2 || m.is_video === true || (Array.isArray(m.video_versions) && m.video_versions.length > 0) || /Video/.test(String(m.__typename || ''));
  if (isVideo) {
    var duration = Number(m.video_duration) || 0;
    if (vidUrl) {
      // lower renditions of the same video (largest first): the fallback after repeated download failures (round 12)
      var alts = [];
      if (Array.isArray(m.video_versions)) {
        var others = m.video_versions.filter(function (c) {
          return c && c.url && c.url !== vidUrl;
        });
        others.sort(function (a, b) {
          return igArea(b) - igArea(a);
        });
        alts = others.slice(0, 3).map(function (c) {
          return c.url;
        });
      }
      return { kind: 'video', url: vidUrl, width: Number(vid && vid.width) || 0, height: Number(vid && vid.height) || 0, poster: picUrl, duration: duration, alt: alts };
    }
    return { kind: 'video-unreadable', url: null, width: 0, height: 0, poster: picUrl, duration: duration };
  }
  if (!picUrl) return null;
  return { kind: 'image', url: picUrl, width: Number(pic && (pic.width || pic.config_width)) || 0, height: Number(pic && (pic.height || pic.config_height)) || 0, poster: null, duration: 0 };
}

/** The media object inside any of the answer shapes. */
export function mediaOf(json) {
  if (!json || typeof json !== 'object') return null;
  if (Array.isArray(json.items) && json.items[0]) return json.items[0];
  var web = json.xdt_api__v1__media__shortcode__web_info;
  if (web && Array.isArray(web.items) && web.items[0]) return web.items[0];
  if (json.graphql && json.graphql.shortcode_media) return json.graphql.shortcode_media;
  if (json.data && json.data.xdt_shortcode_media) return json.data.xdt_shortcode_media;
  if (json.data && json.data.shortcode_media) return json.data.shortcode_media;
  if (json.carousel_media || json.image_versions2 || json.video_versions || json.edge_sidecar_to_children || json.display_url) return json;
  return null;
}

function igFindKey(o, key, depth) {
  if (!o || typeof o !== 'object' || depth > 14) return null;
  if (Object.prototype.hasOwnProperty.call(o, key)) return o[key];
  var vals = Array.isArray(o) ? o : Object.keys(o).map(function (k) {
    return o[k];
  });
  for (var i = 0; i < vals.length; i++) {
    var r = igFindKey(vals[i], key, depth + 1);
    if (r) return r;
  }
  return null;
}

/** The post data in the JSON blocks of a post page: the first block that holds a media object for `code`, or null. */
export function mediaFromPageBlocks(texts, code) {
  for (var i = 0; i < texts.length; i++) {
    var t = texts[i];
    if (!t || t.indexOf('xdt_api__v1__media__shortcode__web_info') < 0) continue;
    var j;
    try {
      j = JSON.parse(t);
    } catch (e) {
      continue;
    }
    var found = igFindKey(j, 'xdt_api__v1__media__shortcode__web_info', 0);
    var m = found && found.items && found.items[0];
    if (m && (!m.code || m.code === code)) return { items: [m] };
  }
  return null;
}

function igCaption(m) {
  if (!m) return '';
  if (m.caption && typeof m.caption.text === 'string') return m.caption.text;
  var e = m.edge_media_to_caption && m.edge_media_to_caption.edges && m.edge_media_to_caption.edges[0];
  return e && e.node && typeof e.node.text === 'string' ? e.node.text : '';
}

/**
 * The slides of a post, in order. `videosUnreadable`: how many video slides had no readable file.
 * Unlike the extension, a video without a file gives NO picture item: a cover is never the result (app rule).
 */
export function parsePost(json, wantedCode) {
  var m = mediaOf(json);
  var empty = { ok: false, code: wantedCode || null, author: '', caption: '', items: [], videosUnreadable: 0 };
  if (!m) return empty;
  var code = m.code || m.shortcode || wantedCode || null;
  var author = String((m.user && m.user.username) || (m.owner && m.owner.username) || '');
  var slides;
  if (Array.isArray(m.carousel_media) && m.carousel_media.length) slides = m.carousel_media;
  else if (m.edge_sidecar_to_children && Array.isArray(m.edge_sidecar_to_children.edges) && m.edge_sidecar_to_children.edges.length) {
    slides = m.edge_sidecar_to_children.edges.map(function (e) {
      return e && e.node;
    });
  } else slides = [m];
  var items = [];
  var unreadable = 0;
  for (var i = 0; i < slides.length; i++) {
    var l = leafOf(slides[i]);
    if (!l) continue;
    if (l.kind === 'video-unreadable') {
      unreadable++;
      continue;
    }
    items.push(l);
  }
  return { ok: items.length > 0, code: code, author: author, caption: igCaption(m), items: items, videosUnreadable: unreadable };
}
