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
  // [n] stands for the untranslated content between text nodes n-1 and n of one block.
  const marker = /(\s*)[[［【]\s*(\d+)\s*[\]］】](\s*)/gu;
  function eligible(node) {
    const parent = node.parentElement;
    return parent && !parent.closest(excluded) && !parent.isContentEditable &&
      parent.closest("[translate]")?.getAttribute("translate")?.toLowerCase() !== "no";
  }
  if (action === "collect") {
    const nodes = [];
    const units = [];
    const blocks = new Map();
    function blockOf(element) {
      if (!blocks.has(element)) {
        const display = getComputedStyle(element).display;
        const inline = element !== document.body && element.parentElement &&
          (display === "inline" || display === "contents");
        blocks.set(element, inline ? blockOf(element.parentElement) : element);
      }
      return blocks.get(element);
    }
    for (const node of state.originals.keys()) {
      if (!node.isConnected) state.originals.delete(node);
    }
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    let unit;
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (!eligible(node)) continue;
      const prior = state.originals.get(node);
      const original = prior && node.data === prior.translation ? prior.original : node.data;
      const text = original.trim();
      if (!/\p{L}/u.test(text)) continue;
      const block = blockOf(node.parentElement);
      const flat = text.replace(/\s+/gu, " ");
      if (unit?.block !== block || unit.text.length + flat.length > 1500) {
        unit = { block, start: nodes.length, text: flat, parts: [text] };
        units.push(unit);
      } else {
        const separator = (/\s$/u.test(nodes.at(-1).original) ? " " : "") +
          `[${unit.parts.length}]` + (/^\s/u.test(original) ? " " : "");
        unit.text += separator + flat;
        unit.parts.push(text);
      }
      nodes.push({ node, original, expected: node.data });
    }
    state.job = { id: payload, nodes, units };
    // Text that already looks like a marker would make the split ambiguous.
    return units.map(({ start, text, parts }) => ({
      start, parts, text: parts.some(part => part.match(marker)) ? null : text
    }));
  }
  if (state.job?.id !== payload.id) throw new Error("Сеанс перевода завершён.");
  if (action === "finish") {
    delete state.job;
    return;
  }
  function write(index, translation) {
    const { node, expected, original } = state.job.nodes[index];
    if (!node.isConnected || node.data !== expected || !eligible(node)) return 0;
    node.data = translation;
    state.originals.set(node, { original, translation });
    return 1;
  }
  if (action === "applyUnit") {
    // Split a whole-block translation at its markers; null asks for a per-node fallback.
    const unit = state.job.units[payload.unit];
    const translation = payload.translation;
    if (typeof translation !== "string" || !/\p{L}/u.test(translation)) return null;
    const pieces = [];
    let last = 0;
    let before = null;
    for (const match of translation.matchAll(marker)) {
      if (Number(match[2]) !== pieces.length + 1) return null;
      pieces.push({ text: translation.slice(last, match.index), before, after: match[1] !== "" });
      before = match[3] !== "";
      last = match.index + match[0].length;
    }
    pieces.push({ text: translation.slice(last), before, after: null });
    if (pieces.length !== unit.parts.length) return null;
    // Spacing next to a marker follows the translation; outer spacing stays as in the page.
    // A space is added only where the page had none on either side of that marker, so it is never doubled.
    const leads = pieces.map((piece, offset) => state.job.nodes[unit.start + offset].original.match(/^\s*/u)[0]);
    const trails = pieces.map((piece, offset) => state.job.nodes[unit.start + offset].original.match(/\s*$/u)[0]);
    function side(spaced, original, other, character) {
      if (spaced) return original || (other ? "" : " ");
      return original && character && /[\p{L}\p{N}]/u.test(character) ? original : "";
    }
    let count = 0;
    pieces.forEach((piece, offset) => {
      const index = unit.start + offset;
      const core = piece.text.trim();
      const lead = piece.before === null ? leads[offset] : side(piece.before, leads[offset], trails[offset - 1], core[0]);
      const trail = piece.after === null ? trails[offset] : side(piece.after, trails[offset], leads[offset + 1], core.at(-1));
      count += write(index, core ? lead + core + trail : (lead || trail ? " " : ""));
    });
    return count;
  }
  let count = 0;
  for (const [index, result] of payload.results) {
    if (!result?.trim()) continue;
    const { original } = state.job.nodes[index];
    count += write(index, original.replace(/\S[\s\S]*\S|\S/u, () => result.trim()));
  }
  return count;
}
