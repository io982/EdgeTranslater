const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
const { spawnSync } = require("node:child_process");

test("Edge preserves the Python paragraph, interactive elements and subsequent site edits", () => {
  const edge = [
    process.env.EDGE_PATH,
    ...["ProgramFiles(x86)", "ProgramFiles", "LOCALAPPDATA"].map(key =>
      path.join(process.env[key] || "", "Microsoft/Edge/Application/msedge.exe"))
  ].find(executable => executable && fs.existsSync(executable));
  assert.ok(edge, "Set EDGE_PATH to your Edge executable");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "edge-text-test-"));
  try {
    const fixture = path.join(dir, "page.html");
    const implementation = fs.readFileSync(path.join(__dirname, "../extension/page.js"), "utf8");
    fs.writeFileSync(fixture, `<!doctype html><meta charset="utf-8">
      <p>In Python, variables are like labeled boxes for storing and referencing data of different types. To create a variable, write its name on the left, followed by the assignment (<code>=</code>) operator and the value you want to store on the right. Here's an example of how to create <code>name</code> and <code>age</code> variables:</p>
      <a href="#x"><strong> Click here </strong></a><pre>protected</pre>
      <div contenteditable>editable</div><div translate="no">verbatim</div>
      <div id="status"></div><p id="em">see a <em>permission denied</em> error</p><script>${implementation}</script><script>
      function check(value, description) { if (!value) throw Error(description); }
      try {
        const p = document.querySelector("p"), before = p.innerHTML;
        const children = [...p.childNodes], link = document.querySelector("a");
        let clicked = false;
        link.addEventListener("click", e => { e.preventDefault(); clicked = true; });
        const units = pageAction("collect", "first");
        check(units.length === 3 && units[1].text === "Click here" && units[1].start === 4, "protected regions");
        const em = document.querySelector("#em");
        check(units[2].text === "see a [1]permission denied[2] error", "markers around emphasis");
        check(pageAction("applyUnit", { id: "first", unit: 2, translation: "ошибка [1] «отказано» [2], см." }) === 3 &&
          em.innerHTML === "ошибка <em>«отказано»</em>, см.", "no doubled spaces around emphasis");
        check(units[0].text === "In Python, variables are like labeled boxes for storing and referencing data of different types. To create a variable, write its name on the left, followed by the assignment ([1]) operator and the value you want to store on the right. Here's an example of how to create [2] and [3] variables:", "block with markers");
        check(units[0].parts.length === 4 && units[0].parts[2] === "and", "fallback parts");
        check(pageAction("applyUnit", { id: "first", unit: 0, translation: "В Python ([2]) и [1] значение" }) === null, "reordered markers");
        check(pageAction("applyUnit", { id: "first", unit: 0, translation: "В Python ([1]) и значение" }) === null, "missing marker");
        check(p.innerHTML === before, "rejected translation leaves the page untouched");
        const whole = "В Python переменные похожи на помеченные контейнеры. Чтобы создать переменную, напишите её имя слева, затем оператор присваивания ([1]) и значение справа. Вот пример создания переменных [2] и [3]:";
        check(pageAction("applyUnit", { id: "first", unit: 0, translation: whole }) === 4, "whole block applied");
        check(children.length === p.childNodes.length && children.every((n,i) => n === p.childNodes[i]), "node identity and order");
        check(p.innerHTML === "В Python переменные похожи на помеченные контейнеры. Чтобы создать переменную, напишите её имя слева, затем оператор присваивания (<code>=</code>) и значение справа. Вот пример создания переменных <code>name</code> и <code>age</code>:", "words move across inline code");
        pageAction("apply", { id: "first", results: [[4, "Нажмите"]] });
        check(link.textContent === " Нажмите ", "whitespace");
        link.click(); check(clicked, "event listener");
        const second = pageAction("collect", "second");
        check(JSON.stringify(second) === JSON.stringify(units), "retranslation uses originals");
        const parts = ["В Python используйте оператор (", ") и значение. Создайте", "и", "для примера:"];
        check(pageAction("apply", { id: "second", results: parts.map((s, i) => [i, s]) }) === 4, "per-node fallback");
        check(p.innerHTML === "В Python используйте оператор (<code>=</code>) и значение. Создайте <code>name</code> и <code>age</code> для примера:", "fallback alignment");
        check(JSON.stringify(pageAction("collect", "third")) === JSON.stringify(units), "originals after fallback");
        check(pageAction("applyUnit", { id: "third", unit: 0, translation: "Python[1]создать [2]и[3]:" }) === 4 &&
          p.innerHTML === "Python<code>=</code>создать <code>name</code> и <code>age</code>:", "spacing next to markers");
        link.firstChild.firstChild.data = "site update";
        check(pageAction("apply", { id: "third", results: [[4,"Устарело"]] }) === 0, "stale write");
        pageAction("restore");
        check(p.innerHTML === before && link.textContent === "site update", "non-destructive restore");
        document.querySelector("#status").textContent = "PASS";
      } catch (e) { document.querySelector("#status").textContent = e.message; }
      </script>`);
    const run = spawnSync(edge, ["--headless", "--disable-gpu", "--no-first-run",
      "--disable-background-networking", "--user-data-dir=" + path.join(dir, "profile"),
      "--dump-dom", pathToFileURL(fixture).href], { encoding: "utf8", timeout: 60000 });
    assert.ifError(run.error);
    assert.equal(run.status, 0, run.stderr);
    assert.match(run.stdout, /<div id="status">PASS<\/div>/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
  }
});
