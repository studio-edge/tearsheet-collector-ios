// Context actions (Safari on Mac and iPad). On iPhone Safari has no context menu API: use the toolbar popup.
const api = typeof browser !== 'undefined' ? browser : chrome;

function send(message) {
  return api.runtime.sendNativeMessage('application.id', message);
}

if (api.contextMenus) {
  api.runtime.onInstalled.addListener(() => {
    try {
      api.contextMenus.create({ id: 'ts-image', title: 'Save picture to TEARSHEET', contexts: ['image'] });
      api.contextMenus.create({ id: 'ts-page', title: 'Save page to TEARSHEET', contexts: ['page'] });
    } catch (e) {
      /* the menu is not available here */
    }
  });
  api.contextMenus.onClicked.addListener((info, tab) => {
    if (info.menuItemId === 'ts-image' && info.srcUrl) {
      send({ kind: 'image', url: info.srcUrl, pageUrl: (tab && tab.url) || info.pageUrl, title: (tab && tab.title) || '' });
    } else if (info.menuItemId === 'ts-page') {
      send({ kind: 'page', url: (tab && tab.url) || info.pageUrl, pageUrl: (tab && tab.url) || info.pageUrl, title: (tab && tab.title) || '' });
    }
  });
}
