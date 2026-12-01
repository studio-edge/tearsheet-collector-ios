// Plain controls only (function first). One button for the page, one tap target per picture.
const api = typeof browser !== 'undefined' ? browser : chrome;
const statusEl = document.getElementById('status');

function send(message) {
  return api.runtime.sendNativeMessage('application.id', message);
}

async function save(message) {
  statusEl.textContent = 'Saving...';
  try {
    const r = await send(message);
    statusEl.textContent = r && r.ok ? 'Saved. The app uploads it in the background.' : 'Not saved: ' + ((r && r.error) || 'no answer');
  } catch (e) {
    statusEl.textContent = 'Not saved: ' + e;
  }
}

async function start() {
  const tabs = await api.tabs.query({ active: true, currentWindow: true });
  const tab = tabs[0];
  if (!tab) {
    statusEl.textContent = 'No page.';
    return;
  }
  document.getElementById('page').addEventListener('click', () => save({ kind: 'page', url: tab.url, pageUrl: tab.url, title: tab.title || '' }));
  try {
    const results = await api.scripting.executeScript({
      target: { tabId: tab.id },
      func: () =>
        Array.from(document.images)
          .map((i) => ({ src: i.currentSrc || i.src, w: i.naturalWidth, h: i.naturalHeight }))
          .filter((i) => /^https?:/.test(i.src) && i.w >= 150 && i.h >= 150)
          .slice(0, 60),
    });
    const list = (results && results[0] && results[0].result) || [];
    const box = document.getElementById('pictures');
    for (const p of list) {
      const b = document.createElement('button');
      b.type = 'button';
      const img = document.createElement('img');
      img.src = p.src;
      img.style.maxWidth = '120px';
      img.style.maxHeight = '120px';
      b.appendChild(img);
      b.addEventListener('click', () => save({ kind: 'image', url: p.src, pageUrl: tab.url, title: tab.title || '' }));
      box.appendChild(b);
    }
    if (list.length === 0) box.textContent = 'No picture found.';
  } catch (e) {
    document.getElementById('pictures').textContent = 'Pictures could not be read: ' + e;
  }
}

start();
