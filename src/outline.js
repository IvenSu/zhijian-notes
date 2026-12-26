"use strict";

const outlineNav = document.getElementById("outline-nav");
const closedSections = new Set();
let outlineTimer, outlineRevision = 0, sourceParser, sourceIndex;
let outlineEntries = [], outlineSignature = null, activeHeading = -1;
let scrollFrame = 0, jumpScrollTop = null;

function initOutline() {
  byId("contents-toggle").onclick = () => showContents(true);
  byId("contents-close").onclick = () => showContents(false);
  byId("outline-pane").onkeydown = event => { if (event.key === "Escape") showContents(false); };
  sourceField.addEventListener("selectionchange", () => {
    if (outlineVisible() && mode === "source") highlightSourceCaret();
  });
}

function showContents(show) {
  byId("outline-pane").hidden = !show;
  const toggle = byId("contents-toggle");
  toggle.hidden = show;
  toggle.setAttribute("aria-expanded", String(show));
  document.querySelector(".page").classList.toggle("contents-open",show);
  (show ? byId("contents-close") : toggle).focus({preventScroll:true});
  scheduleOutline(0);
  scheduleTableLayout();
}

function resetOutline() {
  sourceIndex = null;
  closedSections.clear();
  outlineEntries = [];
  outlineSignature = null;
  activeHeading = -1;
  jumpScrollTop = null;
  outlineNav.replaceChildren();
  scheduleOutline(0);
}

function outlineVisible() {
  return !!current && !byId("outline-pane").hidden;
}

function richHeadings() {
  if (!rich || richOwner !== current) return [];
  const editor = writingBody();
  const headings = editor.querySelectorAll("h1[data-block],h2[data-block],h3[data-block],h4[data-block],h5[data-block],h6[data-block]");
  return Array.from(headings).filter(el => !el.closest(".vditor-wysiwyg__preview")).map(node => {
    let label = node.textContent;
    if (node.querySelector("img")) {
      const copy = node.cloneNode(true);
      copy.querySelectorAll("img").forEach(img => img.replaceWith(img.alt));
      label = copy.textContent;
    }
    return {level: Number(node.tagName[1]), label: label.replace(/\u200b/g, "").trim(), node};
  });
}

// Source mode needs the original line offsets, including when headings have identical text.
function getSourceParser() {
  if (sourceParser) return sourceParser;
  const script = document.createElement("script");
  script.src = "/vditor/markdown-it/markdown-it.min.js";
  sourceParser = loadElement(script).then(() => {
    const parser = markdownParser();
    parser.block.ruler.before("reference", "image-reference-position", (state, line, end, silent) => {
      if (!silent && state.env.imageDefinitions) {
        const start = state.bMarks[line] + state.tShift[line];
        if (state.src[start] === "[") state.env.imageDefinitions.push(start);
      }
      return false;
    });
    return parser;
  }).catch(error => { sourceParser = null; throw error; });
  return sourceParser;
}

function inlineLabel(tokens) {
  return tokens.map(token => {
    if (token.children) return inlineLabel(token.children);
    if (token.type === "text" || token.type === "code_inline") return token.content;
    return token.type === "softbreak" || token.type === "hardbreak" ? " " : "";
  }).join("");
}

function sourceHeadings(parser, text) {
  if (sourceIndex?.text === text) return sourceIndex.entries;
  const starts = [0];
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1)) starts.push(i + 1);
  const tokens = parser.parse(text, {});
  const entries = [];
  tokens.forEach((token, i) => {
    if (token.type === "heading_open")
      entries.push({level: Number(token.tag[1]), label: inlineLabel(tokens[i + 1].children).trim(), offset: starts[token.map[0]]});
  });
  sourceIndex = {text,entries};
  return entries;
}

function scheduleOutline(delay = 140) {
  clearTimeout(outlineTimer);
  const revision = ++outlineRevision;
  if (!outlineVisible()) return;
  outlineTimer = setTimeout(async () => {
    try {
      const parser = mode === "source" ? await getSourceParser() : null;
      if (revision !== outlineRevision || !outlineVisible()) return;
      outlineEntries = parser ? sourceHeadings(parser, current.text) : richHeadings();
      const signature = JSON.stringify(outlineEntries.map(e => [e.level, e.label]));
      if (signature !== outlineSignature) {
        outlineSignature = signature;
        buildOutline();
      }
      if (parser) highlightSourceCaret(); else updateScrollHighlight();
    } catch (error) { if (revision === outlineRevision) notice("无法显示目录：" + error.message, true); }
  }, delay);
}

function buildOutline() {
  const roots = [], ancestors = [];
  outlineEntries.forEach((entry, index) => {
    while (ancestors.length && ancestors.at(-1).level >= entry.level) ancestors.pop();
    const siblings = ancestors.length ? ancestors.at(-1).children : roots;
    const section = {index, level: entry.level, label: entry.label, children: []};
    siblings.push(section);
    ancestors.push(section);
  });

  function branch(sections, parentKey) {
    const list = document.createElement("ul");
    list.className = "outline-list";
    const occurrences = new Map();
    for (const item of sections) {
      const li = document.createElement("li"), row = document.createElement("div");
      row.className = "outline-row";
      const label = item.label || "无标题";
      const name = JSON.stringify([item.level, item.label]);
      const ordinal = (occurrences.get(name) || 0) + 1;
      occurrences.set(name, ordinal);
      const key = parentKey + "/" + name + ordinal;
      const link = document.createElement("button");
      link.className = "outline-label";
      link.textContent = link.title = label;
      link.dataset.index = item.index;
      link.onclick = () => goToHeading(item.index);
      li.append(row);
      if (item.children.length) {
        const children = branch(item.children, key);
        const toggle = document.createElement("button");
        toggle.className = "outline-toggle";
        toggle.append(icon("chevron"));
        const setOpen = open => {
          children.hidden = !open;
          toggle.setAttribute("aria-expanded", String(open));
          toggle.setAttribute("aria-label", (open ? "折叠 " : "展开 ") + label);
        };
        setOpen(!closedSections.has(key));
        toggle.onclick = () => {
          const open = children.hidden;
          if (open) closedSections.delete(key); else closedSections.add(key);
          setOpen(open);
        };
        row.append(toggle);
        li.append(children);
      } else {
        const spacer = document.createElement("span");
        spacer.className = "outline-spacer";
        row.append(spacer);
      }
      row.append(link);
      list.append(li);
    }
    return list;
  }
  activeHeading = -1;
  jumpScrollTop = null;
  if (roots.length) outlineNav.replaceChildren(branch(roots, ""));
  else {
    const empty = document.createElement("p");
    empty.className = "list-empty";
    empty.textContent = "添加标题后，章节会显示在这里。";
    outlineNav.replaceChildren(empty);
  }
}

function highlightHeading(index) {
  if (activeHeading === index) return;
  outlineNav.querySelector('[aria-current="location"]')?.removeAttribute("aria-current");
  outlineNav.querySelector('[data-index="' + index + '"]')?.setAttribute("aria-current", "location");
  activeHeading = index;
}
// Headings follow document order. Search only the range around the viewport.
function headingAt(position) {
  let low = 0, high = outlineEntries.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    const entry = outlineEntries[mid];
    if (mode !== "source" ? !entry.node?.isConnected : entry.offset === undefined) return activeHeading;
    const start = mode !== "source" ? entry.node.getBoundingClientRect().top : entry.offset;
    if (start <= position) low = mid + 1;
    else high = mid;
  }
  return low - 1;
}
function highlightSourceCaret() {
  highlightHeading(headingAt(sourceField.selectionStart));
}
function updateScrollHighlight() {
  if (!outlineVisible() || mode !== "write" || !rich || !outlineEntries.length) return;
  const editor = writingBody();
  if (jumpScrollTop !== null && Math.abs(jumpScrollTop - editor.scrollTop) < 1) return;
  jumpScrollTop = null;
  const top = editor.getBoundingClientRect().top + 12;
  highlightHeading(headingAt(top));
}
function scheduleScrollHighlight() {
  if (scrollFrame || !outlineVisible() || mode === "source") return;
  scrollFrame = requestAnimationFrame(() => { scrollFrame = 0; updateScrollHighlight(); });
}

function scrollSourceTo(offset) {
  const y = sourceGeometry().y(offset);
  const style = getComputedStyle(sourceField);
  sourceField.focus({preventScroll: true});
  sourceField.setSelectionRange(offset, offset);
  sourceField.scrollTop = Math.max(0, y - parseFloat(style.paddingTop));
}

function scrollWritingTo(node) {
  const editor = writingBody();
  editor.focus({preventScroll:true});
  const range = document.createRange();
  range.selectNodeContents(node);
  range.collapse(false);
  const selection = getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
  editor.scrollTop += node.getBoundingClientRect().top - editor.getBoundingClientRect().top - 8;
}

function goToHeading(index) {
  const entry = outlineEntries[index];
  if (!entry || editingLocked) return;
  if (mode === "source" && entry.offset !== undefined) scrollSourceTo(entry.offset);
  else if (mode === "write" && entry.node?.isConnected) {
    scrollWritingTo(entry.node);
    jumpScrollTop = writingBody().scrollTop;
  } else return;
  highlightHeading(index);
}
