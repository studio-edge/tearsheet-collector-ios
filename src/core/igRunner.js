// The part of the page script that runs INSIDE the hidden web view of a post page (never on the sign-in page).
// scripts/gen-ig-inject.mjs puts igParse.js in front of this file. It uses the parser functions by name.
// RULES (tested): it sends ONE message to the app; the message holds only the media list, the author, the caption, the
// route name and counts. It never sends a cookie, a header, a token or page text. The page's own cookie is read only to
// copy the CSRF value into the header of the ONE same-origin request, as the desktop extension does, and it stays here.
var IG_MODE = typeof window !== 'undefined' && window.__IG_MODE ? String(window.__IG_MODE) : 'post';
var IG_START = Date.now();
var IG_SENT = false;
var IG_APP_ID = '936619743392459';

function igSend(obj) {
  if (IG_SENT) return;
  IG_SENT = true;
  try {
    window.ReactNativeWebView.postMessage(JSON.stringify(obj));
  } catch (e) {
    /* the app waits and ends with a time limit */
  }
}

/** 'login', 'challenge' or null, from the path only (no field of the page is read). */
function igPathState() {
  var p = String(location.pathname || '');
  if (/^\/(challenge|checkpoint)(\/|$)/.test(p) || /two_factor/.test(p) || /^\/accounts\/(suspended|disabled)/.test(p)) return 'challenge';
  if (/^\/accounts\/(login|emailsignup)/.test(p)) return 'login';
  return null;
}

function igBlockTexts() {
  var nodes = document.querySelectorAll('script[type="application/json"]');
  var out = [];
  for (var i = 0; i < nodes.length; i++) out.push(nodes[i].textContent || '');
  return out;
}

function igMessage(state, route, post, extra) {
  var msg = { v: 1, state: state };
  if (route) msg.route = route;
  if (post && post.ok) {
    msg.code = post.code || undefined;
    msg.author = post.author || undefined;
    msg.caption = post.caption || undefined;
    msg.unreadable = post.videosUnreadable || 0;
    msg.slides = post.items.map(function (s) {
      return { kind: s.kind, url: s.url, width: s.width, height: s.height, cover: s.poster || undefined, duration: s.duration || undefined, alt: s.alt && s.alt.length ? s.alt : undefined };
    });
  } else if (post) msg.unreadable = post.videosUnreadable || 0;
  if (extra) msg.diag = extra;
  return msg;
}

var IG_COMPLETE_AT = 0;
function igPathKind() {
  var seg = String(location.pathname || '').split('/')[1] || 'root';
  return /^[a-z_]{1,16}$/.test(seg) ? seg : 'other';
}

function igDiag(texts, json, requestStatus) {
  var keys = [];
  var m = mediaOf(json);
  if (m && typeof m === 'object') keys = Object.keys(m).slice(0, 24);
  var has = false;
  for (var i = 0; i < texts.length; i++) if (texts[i] && texts[i].indexOf('xdt_api__v1__media__shortcode__web_info') >= 0) has = true;
  var vt = 0;
  try {
    vt = document.querySelectorAll('video').length;
  } catch (e) {
    vt = 0;
  }
  return { jsonBlocks: texts.length, hasMediaBlock: has, mediaKeys: keys, requestStatus: requestStatus === undefined ? null : requestStatus, ms: Date.now() - IG_START, videoTags: vt, wall: igPathState() === 'login', pathKind: igPathKind() };
}

var igRequested = false;
function igRequestOnce(code, texts) {
  // ONE same-origin request from inside the page (route "media-info"), only when the page data had no media.
  igRequested = true;
  var id = shortcodeToMediaId(code);
  if (!id) return igSend(igMessage('nodata', null, null, igDiag(texts, null, null)));
  var csrf = /(?:^|;\s*)csrftoken=([^;]+)/.exec(document.cookie || '');
  var headers = { Accept: '*/*', 'X-IG-App-ID': IG_APP_ID, 'X-Requested-With': 'XMLHttpRequest' };
  if (csrf) headers['X-CSRFToken'] = csrf[1];
  var status = null;
  fetch('/api/v1/media/' + id + '/info/', { credentials: 'include', headers: headers })
    .then(function (r) {
      status = r.status;
      return r.ok ? r.text() : null;
    })
    .then(function (t) {
      var json = null;
      try {
        json = t ? JSON.parse(t) : null;
      } catch (e) {
        json = null;
      }
      var post = json ? parsePost(json, code) : null;
      if (post && post.ok) igSend(igMessage('done', 'media-info', post, null));
      else if (post && post.videosUnreadable) igSend(igMessage('novideo', 'media-info', post, null));
      else igSend(igMessage('nodata', null, null, igDiag(texts, json, status)));
    })
    .catch(function () {
      igSend(igMessage('nodata', null, null, igDiag(texts, null, status)));
    });
}

/** A video address that the public page holds in a video element or in the page meta data (https or http address only). */
function igPublicVideo() {
  var vidUrl = null;
  var route = null;
  var cover = null;
  var metas = document.querySelectorAll('meta');
  for (var i = 0; i < metas.length; i++) {
    var prop = metas[i].getAttribute('property') || metas[i].getAttribute('name') || '';
    var content = metas[i].getAttribute('content') || '';
    if (!/^https?:\/\//.test(content)) continue;
    if ((prop === 'og:video:secure_url' || prop === 'og:video') && !vidUrl) {
      vidUrl = content;
      route = 'page-meta';
    }
    if (prop === 'og:image' && !cover) cover = content;
  }
  if (!vidUrl) {
    var vids = document.querySelectorAll('video');
    for (var j = 0; j < vids.length; j++) {
      var src = vids[j].getAttribute('src') || '';
      if (/^https?:\/\//.test(src)) {
        vidUrl = src;
        route = 'video-element';
        break;
      }
    }
  }
  if (!vidUrl) return null;
  var ref = postRefFromUrl(location.href);
  return { v: 1, state: 'done', route: route, code: ref ? ref.code : undefined, unreadable: 0, slides: [{ kind: 'video', url: vidUrl, width: 0, height: 0, cover: cover || undefined }] };
}

function igTick() {
  if (IG_SENT) return;
  var st = igPathState();
  if (IG_MODE === 'probe') return igSend({ v: 1, state: st === 'login' ? 'login' : st === 'challenge' ? 'challenge' : 'other' });
  if (st) return igSend({ v: 1, state: st, diag: igDiag([], null, null) });
  if (igRequested) return;
  var ref = postRefFromUrl(location.href);
  if (!ref) return igSend({ v: 1, state: 'nodata', diag: igDiag([], null, null) });
  var texts = igBlockTexts();
  var json = mediaFromPageBlocks(texts, ref.code);
  var post = json ? parsePost(json, ref.code) : null;
  if (post && post.ok) return igSend(igMessage('done', 'page-data', post, null));
  if (post && post.videosUnreadable) return igSend(igMessage('novideo', 'page-data', post, null));
  var waited = Date.now() - IG_START;
  if (IG_MODE === 'public') {
    // PUBLIC PAGE STEP: no sign-in, NO extra request. The page data, else a video address that the page itself holds.
    var found = document.readyState === 'complete' ? igPublicVideo() : null;
    if (found) return igSend(found);
    // the page data is in the page when it has loaded: 1.5 s after "complete" is the end (it was a flat 8 s: real iPhone 2026-12-07)
    if (document.readyState === 'complete') {
      if (!IG_COMPLETE_AT) IG_COMPLETE_AT = Date.now();
      if (Date.now() - IG_COMPLETE_AT > 1500) igSend({ v: 1, state: 'nodata', diag: igDiag(texts, null, null) });
    } else if (waited > 8000) igSend({ v: 1, state: 'nodata', diag: igDiag(texts, null, null) });
    return;
  }
  if (document.readyState === 'complete' && waited > 800) return igRequestOnce(ref.code, texts);
  if (waited > 12000) igSend({ v: 1, state: 'nodata', diag: igDiag(texts, null, null) });
}

igTick();
var igTimer = setInterval(function () {
  igTick();
  if (IG_SENT) clearInterval(igTimer);
}, 250);
true;
