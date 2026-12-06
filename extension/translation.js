const jobs = new Map();
const ollama = "http://127.0.0.1:11434";
// A short context keeps small models entirely in video memory; a block is at most ~1500 characters.
const ollamaSettings = { keep_alive: "10m", options: { temperature: 0.1, num_ctx: 4096 } };

// The background worker rewrites this document's Origin header so that Ollama accepts it.
async function ollamaRequest(path, body, signal) {
  let response;
  try {
    response = await fetch(ollama + path, body ? { method: "POST", body: JSON.stringify(body), signal } : { signal });
  } catch (error) {
    if (signal?.aborted && signal.reason?.name !== "TimeoutError") throw error;
    throw Error("Ollama не отвечает по адресу 127.0.0.1:11434. Запустите Ollama.");
  }
  if (!response.ok) {
    const { error } = await response.json().catch(() => ({}));
    throw Error(`Ollama: ${error || "ошибка " + response.status}.`);
  }
  return response.json();
}

async function ollamaModels() {
  const signal = AbortSignal.timeout(3000);
  const { models = [] } = await ollamaRequest("/api/tags", null, signal);
  const usable = await Promise.all(models.map(async ({ name }) => {
    const { capabilities } = await ollamaRequest("/api/show", { model: name }, signal);
    return !capabilities || capabilities.includes("completion") ? name : null;
  }));
  return usable.filter(Boolean).sort();
}

async function ollamaTranslator(job) {
  const model = job.engine.slice("ollama:".length);
  const names = new Intl.DisplayNames(["en"], { type: "language" });
  job.text = `Загрузка модели ${model} в Ollama…`;
  await ollamaRequest("/api/generate", { model, ...ollamaSettings }, job.controller.signal);
  const source = names.of(job.source);
  const target = names.of(job.target);
  let messages;
  if (/translategemma/iu.test(model)) {
    // TranslateGemma is trained on this single user message; a system prompt can get translated instead of the text.
    const code = language => ({ zh: "zh-Hans" })[language] || language;
    const prompt = `You are a professional ${source} (${code(job.source)}) to ${target} (${code(job.target)}) translator. ` +
      `Your goal is to accurately convey the meaning and nuances of the original ${source} text while adhering to ` +
      `${target} grammar, vocabulary, and cultural sensitivities.\nProduce only the ${target} translation, without any ` +
      `additional explanations or commentary. Please translate the following ${source} text into ${target}:\n\n\n`;
    messages = text => [{ role: "user", content: prompt + text }];
  } else {
    const system = `You are a professional translator. Translate the text from ${source} to ${target}. ` +
      "The text is one block of a web page. Markers such as [1], [2] stand for code or links that stay " +
      "untranslated: keep every marker exactly once, unchanged, in the same order, placed where it belongs " +
      "grammatically. Reply with the translation only, without quotes, notes or explanations.";
    messages = text => [{ role: "system", content: system }, { role: "user", content: text }];
  }
  return {
    async translate(text, { signal }) {
      // A translation needs far fewer tokens than characters; the cap stops models that reason first.
      const { message, done_reason } = await ollamaRequest("/api/chat", {
        model, keep_alive: ollamaSettings.keep_alive, stream: false, think: false,
        options: { ...ollamaSettings.options, num_predict: text.length + 100 },
        messages: messages(text)
      }, signal);
      if (done_reason === "length") {
        throw Error(`Модель ${model} отвечает слишком длинно: вероятно, она рассуждает перед ответом. Выберите модель без рассуждений.`);
      }
      return message.content.replace(/^[\s\S]*<\/think>/u, "").trim();
    },
    destroy() {}
  };
}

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
    if (job.engine.startsWith("ollama:")) {
      session = await ollamaTranslator(job);
    } else {
      if (!globalThis.Translator) throw Error("В этом профиле Edge недоступен Translator API.");
      const options = { sourceLanguage: job.source, targetLanguage: job.target };
      // Start creation directly inside the message carrying the button's user gesture.
      session = await Translator.create({ ...options, signal: job.controller.signal, monitor(monitor) {
        monitor.addEventListener("downloadprogress", event => {
          job.text = `Загрузка модели: ${Math.round(100 * event.loaded / (event.total || 1))} %.`;
        });
      } });
    }
    job.controller.signal.throwIfAborted();
    const units = await page(job, "collect", job.id);
    collected = true;
    const cache = new Map();
    async function translate(text) {
      if (!cache.has(text)) cache.set(text, await session.translate(text, { signal: job.controller.signal }));
      job.controller.signal.throwIfAborted();
      return cache.get(text);
    }
    let count = 0;
    let split = 0;
    for (let i = 0; i < units.length; i++) {
      job.controller.signal.throwIfAborted();
      job.text = `Перевод: ${i + 1} из ${units.length}.`;
      const { start, text, parts } = units[i];
      // The whole block gives the model context; markers keep code and links in place.
      let applied = text === null ? null :
        await page(job, "applyUnit", { id: job.id, unit: i, translation: await translate(text) });
      if (applied === null) {
        if (parts.length > 1) split++;
        const results = [];
        for (let k = 0; k < parts.length; k++) results.push([start + k, await translate(parts[k])]);
        applied = await page(job, "apply", { id: job.id, results });
      }
      count += applied;
    }
    job.text = `Переведено фрагментов: ${count}.` +
      (split ? ` Абзацев, переведённых по частям: ${split}.` : "");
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
  if (action === "engines") {
    ollamaModels().then(models => reply({ models }), () => reply({ models: [] }));
    return true;
  }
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
    const engine = /^ollama:./u.test(message.engine) ? message.engine : "edge";
    if (source === target) { reply({ error: "Выберите два разных языка." }); return; }
    localStorage.setItem("source", source);
    localStorage.setItem("target", target);
    localStorage.setItem("engine", engine);
    job = { tabId, documentId, source, target, engine, id: crypto.randomUUID(),
      controller: new AbortController(), running: true, text: "Подготовка модели…" };
    jobs.set(tabId, job);
    void run(job);
  }
  reply({ running: !!job?.running, text: job?.text || "",
    source: job?.source || localStorage.getItem("source") || "en",
    target: job?.target || localStorage.getItem("target") || "ru",
    engine: job?.engine || localStorage.getItem("engine") || "edge" });
});
