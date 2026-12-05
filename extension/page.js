// Executed in the extension's isolated world. State belongs to this document.
function pageAction(action, payload) {
  const state = globalThis.edgeTextTranslation ??= { originals: new Map() };
  if (action === "restore") {
    delete state.job;
    for (const [node, record] of state.originals) {
      if (node.isConnected && node.data === record.translation) node.data = record.original;
    }
    state.originals.clear();
    return;
  }
  const excluded = "code,pre,kbd,samp,var,script,style,noscript,textarea,input,select,template,svg,math,[hidden],.notranslate";
  function eligible(node) {
    const parent = node.parentElement;
    return parent && !parent.closest(excluded) && !parent.isContentEditable &&
      parent.closest("[translate]")?.getAttribute("translate")?.toLowerCase() !== "no";
  }
  if (action === "collect") {
    const nodes = [];
    const texts = [];
    for (const node of state.originals.keys()) {
      if (!node.isConnected) state.originals.delete(node);
    }
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (!eligible(node)) continue;
      const prior = state.originals.get(node);
      const original = prior && node.data === prior.translation ? prior.original : node.data;
      const text = original.trim();
      if (!/\p{L}/u.test(text)) continue;
      nodes.push({ node, original, expected: node.data });
      texts.push(text);
    }
    state.job = { id: payload, nodes };
    return texts;
  }
  if (state.job?.id !== payload.id) throw new Error("Сеанс перевода завершён.");
  if (action === "finish") {
    delete state.job;
    return;
  }
  let count = 0;
  for (const [index, result] of payload.results) {
    const { node, expected, original } = state.job.nodes[index];
    if (!node.isConnected || node.data !== expected || !eligible(node) || !result.trim()) continue;
    const translation = original.replace(/\S[\s\S]*\S|\S/u, () => result.trim());
    node.data = translation;
    state.originals.set(node, { original, translation });
    count++;
  }
  return count;
}
