"use strict";

const noteFontSizes = [9,10,11,12,13,14,16,18,20,22,24,28,32];
const formatTextBlock = "p,h1,h2,h3,h4,h5,h6,td,th,li";
let fontRange;

function noteFontSize(style) {
  const size = Number(style?.match(/^font-size:\s*(\d+)pt\s*;?$/i)?.[1]);
  return noteFontSizes.includes(size) ? size : null;
}

function writingRange() {
  const selection = getSelection(), body = writingBody();
  if (selection.rangeCount) {
    const range = selection.getRangeAt(0);
    if (body.contains(range.commonAncestorContainer)) return range.cloneRange();
  }
  const cached = rich.vditor.wysiwyg.range;
  return cached && body.contains(cached.commonAncestorContainer) ? cached.cloneRange() : null;
}

function sizedSpan(size, node) {
  const span = document.createElement("span");
  span.dataset.noteFontSize = size;
  span.append(node);
  return span;
}

function textNodes(root) {
  if (root.nodeType === Node.TEXT_NODE) return [root];
  const walker = document.createTreeWalker(root,NodeFilter.SHOW_TEXT), nodes = [];
  for (let node = walker.nextNode(); node; node = walker.nextNode()) nodes.push(node);
  return nodes;
}

function canSizeText(node) {
  return !node.parentElement?.closest("code,pre:not(.vditor-reset),.vditor-wysiwyg__block,[contenteditable=false]");
}

// Store sized runs as portable inline HTML. Lute's inline HTML tokens let the
// editor keep its Markdown round-trip while exposing only the editable text.
function encodeFontRuns(html) {
  if (!html.includes("data-note-font-size=")) return html;
  const template = document.createElement("template");
  template.innerHTML = html;
  function inlineTag(value) {
    const tag = document.createElement("code");
    tag.dataset.type = "html-inline";
    tag.textContent = value;
    return tag;
  }
  for (const span of template.content.querySelectorAll("span[data-note-font-size]")) {
    const size = Number(span.dataset.noteFontSize);
    if (noteFontSizes.includes(size) && span.textContent.replace(/\u200b/g, "").trim()) {
      span.before(inlineTag(`<span style="font-size:${size}pt">`));
      span.after(inlineTag("</span>"));
    }
    span.replaceWith(...span.childNodes);
  }
  return template.innerHTML;
}

function decodeFontRuns(html) {
  if (!html.includes("&lt;span") || !html.includes("font-size:")) return html;
  const template = document.createElement("template");
  template.innerHTML = html;
  const parents = new Map();
  for (const tag of template.content.querySelectorAll('code[data-type="html-inline"]')) {
    const source = tag.textContent.replace(/\u200b/g, "").trim();
    const parent = tag.parentElement;
    if (/^<span(?:\s[^>]*)?>$/i.test(source)) {
      if (!parents.has(parent)) parents.set(parent,[]);
      const size = noteFontSize(source.match(/^<span\s+style="([^"]+)"\s*>$/i)?.[1]);
      parents.get(parent).push({tag,size});
    } else if (/^<\/span\s*>$/i.test(source)) {
      const opening = parents.get(parent)?.pop();
      if (!opening?.size || opening.tag.parentElement !== parent) continue;
      const fragment = document.createDocumentFragment();
      while (opening.tag.nextSibling && opening.tag.nextSibling !== tag) fragment.append(opening.tag.nextSibling);
      opening.tag.replaceWith(fragment.textContent.replace(/\u200b/g, "").trim() ? sizedSpan(opening.size,fragment) : fragment);
      tag.remove();
    }
  }
  return template.innerHTML;
}

function normalizeWritingMarkdown(html,markdown) {
  return /^\s*(?:<wbr>\s*)?<hr(?:\s|>)/i.test(html) ? markdown.replace(/^---(?=\n|$)/,"***") : markdown;
}

function hydrateWriting(html) {
  return decodeFontRuns(normalizeTaskMarkup(stripHtmlPreviews(html)));
}

function installWritingFormats(lute) {
  const {Md2VditorDOM,SpinVditorDOM,VditorDOM2Md} = lute;
  const leadingRule = /^\s*(?:<wbr>\s*)?<hr(?:\s|>)/i;
  let prepared;
  lute.Md2VditorDOM = markdown => hydrateWriting(prepared?.markdown === markdown ? prepared.html : Md2VditorDOM(markdown));
  lute.SpinVditorDOM = html => {
    const startsWithRule = leadingRule.test(html);
    if (startsWithRule) lute.SetYamlFrontMatter(false);
    try { return hydrateWriting(SpinVditorDOM(encodeFontRuns(html))); }
    finally { if (startsWithRule) lute.SetYamlFrontMatter(true); }
  };
  lute.VditorDOM2Md = html => normalizeWritingMarkdown(html,VditorDOM2Md(encodeFontRuns(html)));
  return display => {
    prepared = display.html === undefined ? null : display;
    try { rich.setValue(display.markdown); }
    finally { prepared = null; }
  };
}

function fontRuns(range) {
  const runs = [];
  for (const node of textNodes(range.commonAncestorContainer)) {
    if (!range.intersectsNode(node) || !canSizeText(node)) continue;
    const start = node === range.startContainer ? range.startOffset : 0;
    const end = node === range.endContainer ? range.endOffset : node.length;
    if (start < end && node.data.slice(start,end).replace(/\u200b/g, "").trim()) runs.push({node,start,end});
  }
  return runs;
}

function splitInlineAround(element, child) {
  if (child.previousSibling) {
    const before = element.cloneNode(false);
    while (element.firstChild !== child) before.append(element.firstChild);
    element.before(before);
  }
  if (child.nextSibling) {
    const after = element.cloneNode(false);
    while (child.nextSibling) after.append(child.nextSibling);
    element.after(after);
  }
}

function sizeFontRun(run, size) {
  const {node,start,end} = run;
  const old = node.parentElement.closest("span[data-note-font-size]");
  if ((old ? Number(old.dataset.noteFontSize) : null) === size) return run;
  const text = start ? node.splitText(start) : node;
  if (text.length > end-start) text.splitText(end-start);
  let part = text;
  if (old) {
    while (part.parentNode !== old) {
      const wrapper = part.parentElement;
      splitInlineAround(wrapper,part);
      part = wrapper;
    }
    splitInlineAround(old,part);
  }
  const anchor = old || part;
  if (size) {
    const placeholder = document.createTextNode("");
    anchor.before(placeholder);
    const span = sizedSpan(size,part);
    if (old) old.remove();
    placeholder.replaceWith(span);
  } else old.replaceWith(part);
  return {node:text,start:0,end:text.length};
}

function applyFontSize(range, size) {
  const editor = rich.vditor;
  if (!editor.wysiwyg.element.contains(range.commonAncestorContainer)) return;
  const selection = getSelection();
  editor.wysiwyg.element.focus({preventScroll:true});
  selection.removeAllRanges(); selection.addRange(range);
  editor.undo.addToUndoStack(editor);
  const runs = fontRuns(range).map(run => sizeFontRun(run,size));
  if (!runs.length) return;
  selection.setBaseAndExtent(runs[0].node,runs[0].start,runs.at(-1).node,runs.at(-1).end);
  commitWritingEdit();
}

function closeFontSizes(restore = false) {
  const menu = byId("font-sizes");
  if (menu.hidden) return;
  menu.hidden = true;
  formatBar.querySelector('[data-type="font-size"]').setAttribute("aria-expanded","false");
  if (restore && fontRange && writingBody().contains(fontRange.commonAncestorContainer)) {
    writingBody().focus({preventScroll:true});
    const selection = getSelection();
    selection.removeAllRanges(); selection.addRange(fontRange);
  }
  fontRange = null;
}

function openFontSizes(event) {
  if (editingLocked || composing || mode !== "write") return;
  const menu = byId("font-sizes");
  if (!menu.hidden) { closeFontSizes(true); return; }
  const range = writingRange();
  if (!range) return;
  const original = range.cloneRange();
  if (range.collapsed) {
    const node = range.startContainer;
    const block = (node.nodeType === Node.TEXT_NODE ? node.parentElement : node).closest(formatTextBlock);
    if (!block || !writingBody().contains(block)) return;
    range.selectNodeContents(block);
    const childList = block.matches("li") && block.querySelector(":scope > :is(ul,ol)");
    if (childList) range.setEndBefore(childList);
  }
  const runs = fontRuns(range);
  if (!runs.length) return;
  fontRange = original;
  const sizes = new Set(runs.map(({node}) => Number(node.parentElement.closest("span[data-note-font-size]")?.dataset.noteFontSize) || null));
  menu.replaceChildren();
  for (const size of [null,...noteFontSizes]) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = size ? `${size} pt` : "默认字号";
    button.setAttribute("role","menuitemradio");
    button.setAttribute("aria-checked",String(sizes.size === 1 && sizes.has(size)));
    button.onclick = () => { closeFontSizes(); applyFontSize(range,size); };
    menu.append(button);
  }
  const trigger = event.currentTarget;
  placePopup(menu,trigger);
  trigger.setAttribute("aria-expanded","true");
  (menu.querySelector('[aria-checked="true"]') || menu.firstElementChild).focus({preventScroll:true});
}

function initFontSizes() {
  const styles = document.createElement("style");
  styles.textContent = noteFontSizes.map(size => `[data-note-font-size="${size}"]{--note-font-size:${size}pt}`).join("\n");
  document.head.append(styles);
  const menu = byId("font-sizes"), trigger = formatBar.querySelector('[data-type="font-size"]');
  trigger.setAttribute("aria-haspopup","menu");
  trigger.setAttribute("aria-controls",menu.id);
  trigger.setAttribute("aria-expanded","false");
  menu.onmousedown = event => event.preventDefault();
  menu.onkeydown = event => {
    if (event.key === "Escape") { event.preventDefault(); closeFontSizes(true); }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const buttons = Array.from(menu.children), i = buttons.indexOf(document.activeElement);
      buttons[(i + (event.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length].focus();
    }
  };
  document.addEventListener("pointerdown",event => {
    if (!menu.contains(event.target) && !trigger.contains(event.target)) closeFontSizes();
  });
  document.addEventListener("focusin",event => {
    if (!menu.contains(event.target) && event.target !== trigger) closeFontSizes();
  });
}

function useParagraph() {
  if (editingLocked || composing) return;
  const body = writingBody(), block = writingBlock(writingRange()?.startContainer);
  if (block?.matches("p")) return;
  if (block?.matches("table")) { editBlock(block,"below"); return; }
  if (block) { convertBlock(block,"p"); return; }
  rich.vditor.undo.addToUndoStack(rich.vditor);
  const p = emptyParagraph();
  body.append(p); finishBlockEdit(p);
}

function insertDivider() {
  if (editingLocked || composing) return;
  const body = writingBody();
  let block = writingBlock(writingRange()?.endContainer) || body.lastElementChild;
  while (block && block.parentElement !== body) block = block.parentElement;
  rich.vditor.undo.addToUndoStack(rich.vditor);
  const rule = document.createElement("hr"), p = emptyParagraph();
  rule.dataset.block = "0";
  if (!block) body.append(rule,p);
  else if (block.matches("p") && !block.textContent.replace(/\u200b/g, "").trim() && !block.querySelector("img,code")) block.replaceWith(rule,p);
  else block.after(rule,p);
  finishBlockEdit(p);
}
