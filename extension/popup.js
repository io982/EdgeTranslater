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
source.value = localStorage.getItem("source") || "en";
target.value = localStorage.getItem("target") || "ru";
let tabId;
function busy(value) {
  source.disabled = target.disabled = start.disabled = restore.disabled = value;
}
async function page(action, payload, documentId) {
  const targetFrame = documentId ? { tabId, documentIds: [documentId] } : { tabId };
  const [reply] = await chrome.scripting.executeScript({
    target: targetFrame, func: pageAction, args: [action, payload ?? null]
  });
  if (!reply || reply.error) throw new Error("Страница изменилась или недоступна.");
  return reply;
}
start.onclick = async () => {
  busy(true);
  let session, documentId;
  const id = crypto.randomUUID();
  try {
    if (source.value === target.value) throw new Error("Выберите два разных языка.");
    if (!globalThis.Translator) throw new Error("В этом профиле Edge недоступен Translator API.");
    const options = { sourceLanguage: source.value, targetLanguage: target.value };
    if (await Translator.availability(options) === "unavailable") throw new Error("Edge не поддерживает эту языковую пару в текущем профиле.");
    localStorage.setItem("source", source.value);
    localStorage.setItem("target", target.value);
    statusLine.textContent = "Подготовка модели. Оставьте окно открытым.";
    session = await Translator.create({ ...options, monitor(monitor) {
      monitor.addEventListener("downloadprogress", event => {
        statusLine.textContent = `Загрузка модели: ${Math.round(event.loaded * 100)} %. Оставьте окно открытым.`;
      });
    } });
    const reply = await page("collect", id);
    documentId = reply.documentId;
    const texts = reply.result;
    const cache = new Map();
    let count = 0;
    for (let i = 0; i < texts.length; i++) {
      statusLine.textContent = `Перевод: ${i + 1} из ${texts.length}. Оставьте окно открытым.`;
      const text = texts[i];
      if (!cache.has(text)) cache.set(text, await session.translate(text));
      count += (await page("apply", { id, results: [[i, cache.get(text)]] }, documentId)).result;
    }
    statusLine.textContent = `Переведено фрагментов: ${count}.`;
  } catch (error) {
    statusLine.textContent = `Перевод остановлен. ${error.message}`;
  } finally {
    if (documentId) await page("finish", { id }, documentId).catch(() => {});
    session?.destroy();
    busy(false);
  }
};
restore.onclick = async () => {
  busy(true);
  try {
    await page("restore");
    statusLine.textContent = "Исходный текст восстановлен.";
  } catch (error) {
    statusLine.textContent = error.message;
  } finally {
    busy(false);
  }
};
chrome.tabs.query({ active: true, currentWindow: true }).then(([tab]) => {
  if (!tab || !/^(https?|file):/.test(tab.url || "")) {
    statusLine.textContent = "Откройте веб-страницу для перевода.";
    return;
  }
  tabId = tab.id;
  busy(false);
  statusLine.textContent = "Во время перевода держите это окно открытым.";
}).catch(error => { statusLine.textContent = error.message; });
