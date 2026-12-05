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
    outcome = "PASS";
  } catch (error) {
    outcome = error.stack;
  }
  await fetch(origin + "/result", { method: "POST", body: outcome });
  await chrome.windows.remove((await chrome.windows.getCurrent()).id);
}

test("Edge finishes translation after the popup disappears and restores from a new popup", async () => {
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
        return ({One:"Один",two:"два"})[text]; }, destroy() {}
    }; } };\n`;
    const runner = path.join(ext, "translation.js");
    fs.writeFileSync(runner, model + fs.readFileSync(runner, "utf8"));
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
