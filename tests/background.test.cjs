const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const http = require("node:http");
const { spawn } = require("node:child_process");
const { once } = require("node:events");

// Runs as an extension page in the disposable profile. The iframe has the
// actual popup UI and can be destroyed without terminating the harness.
async function exercise(origin) {
  const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
  async function until(fn) {
    for (let i = 0; i < 100; i++) {
      const value = await fn();
      if (value) return value;
      await wait(100);
    }
    throw Error("Timed out: " + fn);
  }
  async function popup() {
    const frame = document.createElement("iframe");
    frame.src = "popup.html";
    document.body.append(frame);
    await until(() => {
      const status = frame.contentDocument?.querySelector("#status");
      return status && status.textContent !== "Подготовка…";
    });
    return frame;
  }
  let outcome;
  try {
    const tab = await chrome.tabs.create({ url: origin, active: true });
    await until(async () => (await chrome.tabs.get(tab.id)).status === "complete");
    const first = await popup();
    const button = first.contentDocument.querySelector("#start");
    if (button.disabled) throw Error(first.contentDocument.querySelector("#status").textContent);
    button.click();
    first.remove();
    const read = async () => (await chrome.scripting.executeScript({
      target: { tabId: tab.id }, func: () => document.querySelector("p").innerHTML
    }))[0].result;
    await until(async () => await read() === "Один <code>x</code> два");
    const next = await popup();
    const status = next.contentDocument.querySelector("#status");
    await until(() => status.textContent === "Переведено фрагментов: 2.");
    next.contentDocument.querySelector("#restore").click();
    await until(async () => await read() === "One <code>x</code> two");
    const third = await popup();
    const engine = third.contentDocument.querySelector("#engine");
    const values = [...engine.options].map(option => option.value).join();
    if (values !== "edge,ollama:fake:1b,ollama:thinker:1b,ollama:translategemma:fake") throw Error("Engines: " + values);
    engine.value = "ollama:thinker:1b";
    third.contentDocument.querySelector("#start").click();
    const ollamaStatus = third.contentDocument.querySelector("#status");
    await until(() => ollamaStatus.textContent.startsWith("Перевод остановлен. Модель thinker:1b отвечает слишком длинно"));
    if (await read() !== "One <code>x</code> two") throw Error("Truncated reply reached the page");
    engine.value = "ollama:fake:1b";
    third.contentDocument.querySelector("#start").click();
    await until(async () => await read() === "Один <code>x</code> два");
    await until(() => ollamaStatus.textContent === "Переведено фрагментов: 2.");
    third.contentDocument.querySelector("#restore").click();
    await until(async () => await read() === "One <code>x</code> two");
    engine.value = "ollama:translategemma:fake";
    third.contentDocument.querySelector("#start").click();
    await until(async () => await read() === "Один <code>x</code> два");
    await until(() => ollamaStatus.textContent === "Переведено фрагментов: 2.");
    third.contentDocument.querySelector("#restore").click();
    await until(async () => await read() === "One <code>x</code> two");
    const fourth = await popup();
    if (fourth.contentDocument.querySelector("#engine").value !== "ollama:translategemma:fake") throw Error("Engine not remembered");
    outcome = "PASS";
  } catch (error) {
    outcome = error.stack;
  }
  await fetch(origin + "/result", { method: "POST", body: outcome });
  await chrome.windows.remove((await chrome.windows.getCurrent()).id);
}

// Mimics Ollama, including its refusal of requests with an extension Origin.
async function fakeOllama(req, res) {
  const origin = req.headers.origin;
  if (origin && origin !== "http://127.0.0.1") {
    res.statusCode = 403;
    return res.end(JSON.stringify({ error: "forbidden origin " + origin }));
  }
  let body = "";
  for await (const chunk of req) body += chunk;
  const data = body ? JSON.parse(body) : {};
  if (req.url === "/api/tags") {
    return res.end(JSON.stringify({ models: [{ name: "fake:1b" }, { name: "embed" }, { name: "thinker:1b" }, { name: "translategemma:fake" }] }));
  }
  if (req.url === "/api/show") {
    return res.end(JSON.stringify({ capabilities: data.model === "embed" ? ["embedding"] : ["completion"] }));
  }
  if (req.url === "/api/generate") return res.end(JSON.stringify({ done: true }));
  if (data.model === "thinker:1b") return res.end(JSON.stringify({ message: { content: "Okay, let's" }, done_reason: "length" }));
  const prompt = data.messages.at(-1).content.split("\n\n\n").at(-1);
  // TranslateGemma gets its own single-message prompt; other models get a system prompt.
  const gemma = "You are a professional English (en) to Russian (ru) translator.";
  const valid = data.options.num_ctx === 4096 && (data.model === "translategemma:fake" ?
    data.messages.length === 1 && data.messages[0].role === "user" && data.messages[0].content.startsWith(gemma) :
    data.model === "fake:1b" && data.messages[0].content.includes("from English to Russian"));
  res.end(JSON.stringify({ message: { content: valid ? "<think>x</think>" + { "One [1] two": "Один [1] два" }[prompt] : "?" } }));
}

test("Edge and Ollama finish translation after the popup disappears and restore from a new popup", async () => {
  const edge = [process.env.EDGE_PATH, ...["ProgramFiles(x86)", "ProgramFiles", "LOCALAPPDATA"]
    .map(key => path.join(process.env[key] || "", "Microsoft/Edge/Application/msedge.exe"))]
    .find(file => file && fs.existsSync(file));
  assert.ok(edge, "Set EDGE_PATH to your Edge executable");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "edge-background-test-"));
  const done = Promise.withResolvers();
  const server = http.createServer(async (req, res) => {
    if (req.url === "/result" && req.method === "POST") {
      let result = "";
      for await (const chunk of req) result += chunk;
      res.end();
      done.resolve(result);
    } else if (req.url.startsWith("/api/")) {
      await fakeOllama(req, res);
    } else {
      res.setHeader("Content-Type", "text/html");
      res.end("<p>One <code>x</code> two</p>");
    }
  });
  let browser, timeout;
  try {
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const origin = "http://127.0.0.1:" + server.address().port;
    const ext = path.join(dir, "extension");
    fs.cpSync(path.join(__dirname, "../extension"), ext, { recursive: true });
    const manifest = JSON.parse(fs.readFileSync(path.join(ext, "manifest.json"), "utf8"));
    manifest.host_permissions = ["http://127.0.0.1/*"];
    fs.appendFileSync(path.join(ext, "background.js"),
      '\nchrome.runtime.onInstalled.addListener(() => chrome.tabs.create({ url: "harness.html" }));');
    fs.writeFileSync(path.join(ext, "manifest.json"), JSON.stringify(manifest));
    fs.writeFileSync(path.join(ext, "harness.html"), '<meta charset="utf-8"><body><script src="harness.js"></script>');
    fs.writeFileSync(path.join(ext, "harness.js"), "(" + exercise + ")(" + JSON.stringify(origin) + ")");
    const model = `globalThis.Translator = { async create() { return {
      async translate(text) { await new Promise(resolve => setTimeout(resolve, 200));
        return ({"One [1] two":"Один [1] два"})[text]; }, destroy() {}
    }; } };\n`;
    const runner = path.join(ext, "translation.js");
    fs.writeFileSync(runner, model + fs.readFileSync(runner, "utf8").replace('"http://127.0.0.1:11434"', JSON.stringify(origin)));
    browser = spawn(edge, ["--headless", "--no-first-run", "--disable-gpu",
      "--disable-background-timer-throttling", "--disable-background-networking",
      "--disable-extensions-except=" + ext, "--load-extension=" + ext,
      "--user-data-dir=" + path.join(dir, "profile"), "about:blank"],
    { stdio: "ignore" });
    browser.on("error", done.reject);
    timeout = setTimeout(() => done.reject(Error("No result from test extension")), 45000);
    assert.equal(await done.promise, "PASS");
  } finally {
    clearTimeout(timeout);
    server.close();
    if (browser && browser.exitCode === null) {
      const exited = once(browser, "exit");
      const stop = setTimeout(() => browser.kill(), 2000);
      await exited.finally(() => clearTimeout(stop));
    }
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
});
