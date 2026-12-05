const source = document.querySelector("#source");
const target = document.querySelector("#target");
const start = document.querySelector("#start");
const restore = document.querySelector("#restore");
const statusLine = document.querySelector("#status");
const names = new Intl.DisplayNames(["ru"], { type: "language" });
for (const select of [source, target]) {
  for (const code of ["en", "ru", "de", "fr", "es", "it", "pt", "zh", "ja", "ko", "uk"]) {
    select.add(new Option(names.of(code), code));
  }
}
let tabId, documentId, timer;
function busy(value) {
  source.disabled = target.disabled = start.disabled = restore.disabled = value;
}
async function request(action, extra = {}) {
  const result = await chrome.runtime.sendMessage({ to: "translation", action, tabId, documentId, ...extra });
  if (!result || result.error) throw Error(result?.error || "Фоновый перевод недоступен.");
  return result;
}
function failure(error) {
  statusLine.textContent = error.message;
  busy(false);
}
function display(result) {
  clearTimeout(timer);
  busy(result.running);
  statusLine.textContent = result.text || "После запуска окно можно закрыть.";
  if (result.running) {
    timer = setTimeout(() => request("status").then(display, failure), 500);
  }
}
start.onclick = () => {
  busy(true);
  request("start", { source: source.value, target: target.value }).then(display, failure);
};
restore.onclick = () => {
  busy(true);
  request("restore").then(display, failure);
};

async function initialize() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !/^(https?|file):/.test(tab.url || "")) {
    statusLine.textContent = "Откройте веб-страницу для перевода.";
    return;
  }
  tabId = tab.id;
  const [ready, frames] = await Promise.all([
    chrome.runtime.sendMessage({ to: "background", action: "prepare" }),
    chrome.scripting.executeScript({ target: { tabId }, func: () => true })
  ]);
  if (ready.error) throw Error(ready.error);
  documentId = frames[0].documentId;
  const result = await request("status");
  source.value = result.source;
  target.value = result.target;
  display(result);
}
initialize().catch(error => { statusLine.textContent = error.message; });
