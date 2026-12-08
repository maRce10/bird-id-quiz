// Clicking the toolbar icon (or the entry in Firefox for Android's extensions menu)
// opens or focuses the quiz page.
async function openQuiz() {
  const url = chrome.runtime.getURL("quiz.html");
  const [existing] = await chrome.tabs.query({ url });
  if (existing) {
    await chrome.tabs.update(existing.id, { active: true });
    // The windows API does not exist on Firefox for Android.
    if (chrome.windows) { try { await chrome.windows.update(existing.windowId, { focused: true }); } catch (_) {} }
  } else {
    await chrome.tabs.create({ url });
  }
}
chrome.action.onClicked.addListener(openQuiz);

// Messages from the list picker on ebird.org pages (picker.js).
chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  if (msg?.type === "pickerShouldShow") {
    // not in the background tab the quiz uses to read eBird pages
    chrome.storage.local.get("helperTabId").then(({ helperTabId }) => reply(sender.tab?.id !== helperTabId));
    return true;
  }
  if (msg?.type === "pickedList" && msg.list) {
    // The quiz page picks this up (now, or when it next opens); picking mode ends; the quiz comes to the front.
    chrome.storage.local.set({ pickedList: msg.list, pickMode: null }).then(openQuiz);
  }
});
