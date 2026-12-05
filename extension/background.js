importScripts("page.js");

let opening;
async function prepare() {
  if (!(await chrome.runtime.getContexts({ contextTypes: ["OFFSCREEN_DOCUMENT"] })).length) {
    opening ??= chrome.offscreen.createDocument({
      url: "translation.html",
      reasons: ["LOCAL_STORAGE"],
      justification: "Read and save language preferences in localStorage for background translation sessions."
    }).finally(() => { opening = null; });
    await opening;
  }
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message.to !== "background") return;
  async function handle() {
    if (message.action === "prepare") {
      await prepare();
      return;
    }
    if (sender.url !== chrome.runtime.getURL("translation.html")) throw Error("Недоступная команда.");
    const { tabId, documentId, action, payload } = message;
    const [frame] = await chrome.scripting.executeScript({
      target: { tabId, documentIds: [documentId] }, func: pageAction, args: [action, payload]
    });
    if (!frame || frame.error) throw Error("Документ больше недоступен.");
    return frame.result;
  }
  handle().then(value => reply({ value }), error => reply({ error: error.message }));
  return true;
});

chrome.tabs.onRemoved.addListener(tabId => {
  chrome.runtime.sendMessage({ to: "translation", action: "forget", tabId }).catch(() => {});
});
