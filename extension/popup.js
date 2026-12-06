const engine = document.querySelector("#engine");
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
engine.add(new Option("Edge — встроенная модель", "edge"));
let tabId, documentId, timer;
function addModel(name) {
  const value = "ollama:" + name;
  if (![...engine.options].some(option => option.value === value)) engine.add(new Option("Ollama — " + name, value));
}
function busy(value) {
  engine.disabled = source.disabled = target.disabled = start.disabled = restore.disabled = value;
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
  request("start", { engine: engine.value, source: source.value, target: target.value }).then(display, failure);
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
  const [result, { models }] = await Promise.all([request("status"), request("engines")]);
  for (const name of models) addModel(name);
  // Keep a remembered model selectable even while Ollama is not running.
  if (result.engine.startsWith("ollama:")) addModel(result.engine.slice("ollama:".length));
  engine.value = result.engine;
  source.value = result.source;
  target.value = result.target;
  display(result);
}
initialize().catch(error => { statusLine.textContent = error.message; });
