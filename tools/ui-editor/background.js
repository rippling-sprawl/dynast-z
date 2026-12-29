// Toolbar icon → toggle the editor in the current tab. On non-localhost tabs
// there is no content script to receive it, so the message just fails quietly.
chrome.action.onClicked.addListener((tab) => {
  if (tab.id != null) chrome.tabs.sendMessage(tab.id, { type: 'dz-ui-editor:toggle' }).catch(() => {});
});
