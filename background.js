// Clicking the toolbar icon (or the entry in Firefox for Android's extensions menu)
// opens or focuses the quiz page.
chrome.action.onClicked.addListener(async () => {
  const url = chrome.runtime.getURL("quiz.html");
  const [existing] = await chrome.tabs.query({ url });
  if (existing) {
    await chrome.tabs.update(existing.id, { active: true });
    // The windows API does not exist on Firefox for Android.
    if (chrome.windows) { try { await chrome.windows.update(existing.windowId, { focused: true }); } catch (_) {} }
  } else {
    await chrome.tabs.create({ url });
  }
});
