const jobs = new Map();

async function page(job, action, payload = null) {
  const reply = await chrome.runtime.sendMessage({
    to: "background", action, payload, tabId: job.tabId, documentId: job.documentId
  });
  if (reply.error) throw Error(reply.error);
  return reply.value;
}

async function run(job) {
  let session;
  let collected = false;
  try {
    if (!globalThis.Translator) throw Error("В этом профиле Edge недоступен Translator API.");
    const options = { sourceLanguage: job.source, targetLanguage: job.target };
    // Start creation directly inside the message carrying the button's user gesture.
    session = await Translator.create({ ...options, signal: job.controller.signal, monitor(monitor) {
      monitor.addEventListener("downloadprogress", event => {
        job.text = `Загрузка модели: ${Math.round(100 * event.loaded / (event.total || 1))} %.`;
      });
    } });
    job.controller.signal.throwIfAborted();
    const texts = await page(job, "collect", job.id);
    collected = true;
    const cache = new Map();
    let count = 0;
    for (let i = 0; i < texts.length; i++) {
      job.controller.signal.throwIfAborted();
      job.text = `Перевод: ${i + 1} из ${texts.length}.`;
      const text = texts[i];
      if (!cache.has(text)) cache.set(text, await session.translate(text, { signal: job.controller.signal }));
      job.controller.signal.throwIfAborted();
      count += await page(job, "apply", { id: job.id, results: [[i, cache.get(text)]] });
    }
    job.text = `Переведено фрагментов: ${count}.`;
  } catch (error) {
    job.text = `Перевод остановлен. ${error.message}`;
  } finally {
    if (collected) await page(job, "finish", { id: job.id }).catch(() => {});
    session?.destroy();
    job.running = false;
  }
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message.to !== "translation" || sender.id !== chrome.runtime.id) return;
  const { action, tabId, documentId } = message;
  let job = jobs.get(tabId);
  if (action === "forget" || (job && job.documentId !== documentId)) {
    job?.controller.abort();
    jobs.delete(tabId);
    job = null;
  }
  if (action === "forget") return;
  if (action === "restore") {
    if (job?.running) { reply({ error: "Перевод ещё выполняется." }); return; }
    page({ tabId, documentId }, "restore").then(() => {
      jobs.delete(tabId);
      reply({ text: "Исходный текст восстановлен." });
    }, error => reply({ error: error.message }));
    return true;
  }
  if (action === "start" && !job?.running) {
    const { source, target } = message;
    if (source === target) { reply({ error: "Выберите два разных языка." }); return; }
    localStorage.setItem("source", source);
    localStorage.setItem("target", target);
    job = { tabId, documentId, source, target, id: crypto.randomUUID(),
      controller: new AbortController(), running: true, text: "Подготовка модели…" };
    jobs.set(tabId, job);
    void run(job);
  }
  reply({ running: !!job?.running, text: job?.text || "",
    source: job?.source || localStorage.getItem("source") || "en",
    target: job?.target || localStorage.getItem("target") || "ru" });
});
