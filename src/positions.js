"use strict";

// Map visible text in document order. Identical paragraphs must not all land
// on the first occurrence. Never search the remaining document for every run.
let writingIndex, sourceLayout, lastSwap, layoutTimer;
function resetPositions() {
  lastSwap = null;
  releasePositionCaches();
}

function releasePositionCaches() {
  writingIndex = null;
  releaseSourceLayout();
}

function releaseSourceLayout() {
  clearTimeout(layoutTimer);
  sourceLayout?.mirror?.remove();
  sourceLayout = null;
}

function upperBound(items, target, value) {
  let lo = 0, hi = items.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (value(items[mid]) <= target) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function positionIndex(target) {
  if (writingIndex?.text !== current.text) {
    const index = writingIndex = {text:current.text,runs:[],nodes:new WeakMap()};
    index.pending = scanWriting(index);
  }
  // Resume the cursor only as far as the requested node or source offset.
  // A jump near the top of a book should not index the remaining chapters.
  const index = writingIndex;
  while (index.pending) {
    if (typeof target === "number") {
      if (index.runs.at(-1)?.end > target) break;
    } else if (index.last && (index.last === target ||
        (index.last.compareDocumentPosition(target) & Node.DOCUMENT_POSITION_PRECEDING))) break;
    if (index.pending.next().done) index.pending = null;
  }
  return index;
}

function* scanWriting(index) {
  const {text,runs,nodes} = index;
  let count = 0;
  const walker = document.createTreeWalker(writingBody(),NodeFilter.SHOW_TEXT);
  let cursor = 0;
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (++count % 128 === 0) yield;
    index.last = node;
    if (node.parentElement.closest(".diagram-preview,.vditor-wysiwyg__preview")) continue;
    const parts = [];
    for (const match of node.data.matchAll(/[^\u200b\r\n]+/g)) {
      const value = match[0].trim();
      if (!value) continue;
      const found = text.slice(cursor,cursor + 8192 + value.length).indexOf(value);
      if (found < 0) continue;
      const start = cursor + found, end = start + value.length;
      const run = {node,start,end,offset:match.index + match[0].indexOf(value)};
      runs.push(run);
      parts.push(run);
      cursor = end;
    }
    if (parts.length) nodes.set(node,parts);
  }
}

function markdownOffset(node,offset,fallback) {
  if (!node) return fallback;
  if (node.nodeType !== Node.TEXT_NODE) {
    const child = node.childNodes[offset] || node.lastChild;
    if (!child) return fallback;
    const start = offset < node.childNodes.length;
    const walker = document.createTreeWalker(child,NodeFilter.SHOW_TEXT);
    node = child.nodeType === Node.TEXT_NODE ? child : start ? walker.nextNode() : walker.lastChild();
    if (!node) return fallback;
    offset = start ? 0 : node.length;
  }
  const parts = positionIndex(node).nodes.get(node);
  if (!parts) return fallback;
  const run = parts[Math.max(0,upperBound(parts,offset,r => r.offset)-1)];
  return Math.max(run.start,Math.min(run.end,run.start+offset-run.offset));
}

function writingPoint(offset, end = false) {
  const {runs} = positionIndex(offset);
  if (!runs.length) return null;
  const at = upperBound(runs,offset,r => r.start);
  let run = runs[Math.max(0,at-1)];
  if (end && at > 1 && offset === run.start && runs[at-2].end === offset) run = runs[at-2];
  if (offset > run.end && at < runs.length) {
    // Heading/list markers can be longer than the gap to the previous
    // paragraph. Bind a prefix to its own line before comparing distances.
    const next = runs[at], text = current.text;
    const before = text.slice(run.end,offset).includes("\n");
    const after = text.slice(offset,next.start).includes("\n");
    if (before !== after ? before : next.start-offset <= offset-run.end) run = next;
  }
  if (!run.node.isConnected) return null;
  return [run.node,run.offset + Math.max(0,Math.min(offset,run.end)-run.start)];
}

function writingTop(offset) {
  const point = writingPoint(offset);
  if (!point) return null;
  const range = document.createRange();
  range.setStart(...point);
  range.collapse(true);
  const rect = range.getBoundingClientRect();
  const visible = rect.height ? rect : point[0].parentElement.closest("[data-block]")?.getBoundingClientRect();
  return visible?.height ? visible.top - writingBody().getBoundingClientRect().top : null;
}

// Unwrapped source lines only need an offset table. For soft wrapping use
// one cached measurement surface at the textarea's actual content width.
function sourceGeometry() {
  clearTimeout(layoutTimer);
  layoutTimer = setTimeout(releaseSourceLayout,8000);
  const width = sourceField.clientWidth, text = current.text;
  if (sourceLayout?.text === text && sourceLayout.width === width) return sourceLayout;
  sourceLayout?.mirror?.remove();
  const style = getComputedStyle(sourceField), starts = [0];
  const height = parseFloat(style.lineHeight), top = parseFloat(style.paddingTop);
  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n",i+1)) starts.push(i+1);
  const wrapped = sourceField.scrollHeight > Math.max(sourceField.clientHeight,
    top+parseFloat(style.paddingBottom)+starts.length*height)+2;
  if (!wrapped) {
    return sourceLayout = {text,width,
      y:offset => top + (upperBound(starts,offset,n=>n)-1)*height,
      offset:y => starts[Math.min(starts.length-1,Math.max(0,Math.ceil((y-top)/height)))]};
  }
  const mirror = document.createElement("div");
  Object.assign(mirror.style,{position:"fixed",visibility:"hidden",pointerEvents:"none",left:"0",top:"0",
    contain:"layout style paint",width:width+"px",padding:style.padding,font:style.font,lineHeight:style.lineHeight,
    letterSpacing:style.letterSpacing,tabSize:style.tabSize,whiteSpace:"pre-wrap",overflowWrap:"break-word"});
  const node = document.createTextNode(text+"\u200b");
  mirror.append(node);
  document.body.append(mirror);
  const range = document.createRange();
  function y(offset) {
    range.setStart(node,Math.min(text.length,offset));
    range.collapse(true);
    return range.getBoundingClientRect().top;
  }
  function offset(target) {
    let low = 0, high = text.length;
    while (low < high) {
      const mid = (low+high) >>> 1;
      if (y(mid) < target) low = mid+1;
      else high = mid;
    }
    return low;
  }
  return sourceLayout = {text,width,mirror,y,offset};
}

function capturePosition() {
  const source = mode === "source", el = source ? sourceField : writingBody();
  const range = source ? null : writingRange();
  const start = source ? el.selectionStart : markdownOffset(range?.startContainer,range?.startOffset,current.view.caret);
  const end = source ? el.selectionEnd : Math.max(start,markdownOffset(range?.endContainer,range?.endOffset,start));
  const backwards = source ? el.selectionDirection === "backward" :
    !!range && !range.collapsed && getSelection().anchorNode === range.endContainer && getSelection().anchorOffset === range.endOffset;
  const max = Math.max(0,el.scrollHeight-el.clientHeight);
  return {mode,start,end,backwards,range,top:el.scrollTop,left:el.scrollLeft,max,width:el.clientWidth,height:el.clientHeight};
}

function captureSwitch() {
  const pos = capturePosition();
  const previous = lastSwap?.text === current.text && lastSwap.to.mode === mode ? lastSwap : null;
  if (previous) {
    const {from,to} = previous;
    if (to.start === pos.start && to.end === pos.end && to.backwards === pos.backwards)
      pos.selection = from;
    if (Math.abs(pos.top-to.top) < 1 && pos.width === to.width && pos.height === to.height)
      pos.scroll = from;
  }
  if (pos.scroll || pos.top < 1 || pos.top >= pos.max-1) return pos;
  const source = mode === "source", focus = pos.backwards ? pos.start : pos.end;
  const y = source ? sourceGeometry().y(focus)-pos.top : writingTop(focus);
  if (y !== null && y >= 0 && y < pos.height-8) {
    pos.anchor = {offset:focus,y};
  } else if (source) {
    const layout = sourceGeometry(), offset = layout.offset(pos.top+4);
    pos.anchor = {offset,y:layout.y(offset)-pos.top};
  } else {
    const body = writingBody(), rect = body.getBoundingClientRect();
    const range = document.caretRangeFromPoint(rect.left+18,rect.top+16);
    if (range && body.contains(range.startContainer)) {
      const offset = markdownOffset(range.startContainer,range.startOffset,null);
      const top = offset === null ? null : writingTop(offset);
      if (top !== null && Math.abs(top) < pos.height) pos.anchor = {offset,y:top};
    }
  }
  return pos;
}

function setWritingSelection(pos) {
  const range = pos.range;
  const live = range && writingBody().contains(range.commonAncestorContainer);
  const start = live ? [range.startContainer,range.startOffset] : writingPoint(pos.start);
  const end = live ? [range.endContainer,range.endOffset] : pos.end > pos.start ? writingPoint(pos.end,true) : start;
  if (!start || !end) return;
  const selection = getSelection();
  if (pos.backwards) selection.setBaseAndExtent(...end,...start);
  else selection.setBaseAndExtent(...start,...end);
}

function restoreSwitch(pos) {
  const source = mode === "source", el = source ? sourceField : writingBody();
  const selection = pos.selection || pos;
  if (source) el.setSelectionRange(selection.start,selection.end,selection.backwards ? "backward" : "forward");
  else setWritingSelection(selection);
  const saved = pos.scroll;
  if (saved && saved.width === el.clientWidth && saved.height === el.clientHeight) {
    el.scrollTop = saved.top;
    el.scrollLeft = saved.left;
  } else {
    const max = Math.max(0,el.scrollHeight-el.clientHeight);
    let top = pos.max ? max*pos.top/pos.max : 0;
    if (pos.anchor) {
      const {offset,y} = pos.anchor;
      const target = source ? sourceGeometry().y(offset) : writingTop(offset);
      if (target !== null) top = (source ? 0 : el.scrollTop) + target - Math.min(y,el.clientHeight-20);
    }
    el.scrollTop = top;
  }
  // Keep just the last pair, without retaining a chain of previous ranges.
  const {selection:unusedSelection,scroll:unusedScroll,...from} = pos;
  lastSwap = {text:current.text,from,to:capturePosition()};
}
