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
      <div id="status"></div><script>${implementation}</script><script>
      function check(value, description) { if (!value) throw Error(description); }
      try {
        const p = document.querySelector("p"), before = p.innerHTML;
        const children = [...p.childNodes], link = document.querySelector("a");
        let clicked = false;
        link.addEventListener("click", e => { e.preventDefault(); clicked = true; });
        const texts = pageAction("collect", "first");
        check(texts.length === 5 && texts[4] === "Click here", "protected regions");
        const translated = ["В Python используйте оператор (", ") и значение. Создайте", "и", "для примера:", "Нажмите"];
        pageAction("apply", { id: "first", results: translated.map((s, i) => [i,s]) });
        check(children.length === p.childNodes.length && children.every((n,i) => n === p.childNodes[i]), "node identity and order");
        check(p.innerHTML === "В Python используйте оператор (<code>=</code>) и значение. Создайте <code>name</code> и <code>age</code> для примера:", "inline code alignment");
        check(link.textContent === " Нажмите ", "whitespace");
        link.click(); check(clicked, "event listener");
        const second = pageAction("collect", "second");
        check(JSON.stringify(second) === JSON.stringify(texts), "retranslation uses originals");
        link.firstChild.firstChild.data = "site update";
        check(pageAction("apply", { id: "second", results: [[4,"Устарело"]] }) === 0, "stale write");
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
