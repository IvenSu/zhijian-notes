"use strict";

// Keep offsets in UTF-16, as used by both DOM Range and textarea selections.
// Formatting can split one visible word across several nodes. Block boundaries
// and line breaks must still prevent matches between unrelated paragraphs.
function findWritingText(body) {
  const runs = [], pieces = [], breaks = [];
  let block, length = 0;
  const walker = document.createTreeWalker(body,NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,{
    acceptNode(node) {
      if (node.nodeType === Node.TEXT_NODE || node.tagName === "BR") return NodeFilter.FILTER_ACCEPT;
      return node.matches('[hidden],.md-anchor,.diagram-preview,.vditor-wysiwyg__preview,code[data-type="html-inline"],.diagram-block:not(.diagram-edit,.diagram-error),[data-type="math-block"],[data-type="inline-math"]')
        ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP;
    }
  });
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (node.tagName === "BR") { block = null; continue; }
    const parent = node.parentElement.closest(formatTextBlock + ",pre,blockquote");
    for (const part of node.data.matchAll(/[^\u200b]+/g)) {
      if (length && block !== parent) { breaks.push(length); pieces.push("\n"); length++; }
      block = parent;
      runs.push({node,start:length,offset:part.index,length:part[0].length});
      pieces.push(part[0]);
      length += part[0].length;
    }
  }
  return {text:pieces.join(""),runs,breaks};
}

// DOM and textarea offsets both count UTF-16 units. A zero-width match
// belongs to the right-hand run at an inline formatting boundary.
function findRun(index,offset) {
  return upperBound(index.runs,offset,run => run.start)-1;
}

function replacementText(text,results,i,value) {
  const {bounds,stride} = results;
  return value.replace(/\$(\$|&|[0-9]{1,2})/g,(token,key) => {
    if (key === "$") return "$";
    let group = key === "&" ? 0 : Number(key), rest = "";
    if (group*2 >= stride && key.length === 2) {
      group = Number(key[0]);
      rest = key[1];
    }
    if (group*2 >= stride || (!group && key !== "&")) return token;
    const pos = i*stride + group*2;
    return text.slice(bounds[pos],bounds[pos+1]) + rest;
  });
}

// Assemble each changed text node once, even if a long line contains many
// hits. Keep wrappers, links, task controls and other non-text nodes intact.
function replacementEdits(index,results,first,limit,replacement,regex) {
  const {bounds,stride} = results;
  const edits = new Map();
  let resume, changed = 0;
  for (let i = first; i < limit; i++) {
    const start = bounds[i*stride], end = bounds[i*stride+1];
    const value = regex ? replacementText(index.text,results,i,replacement) : replacement;
    resume = start + value.length + (start === end ? 1 : 0);
    if (index.text.slice(start,end) === value) continue;
    changed++;
    const from = findRun(index,start), to = end === start ? from : findRun(index,end-1);
    for (let n = from; n <= to; n++) {
      const {node,offset,start:base,length} = index.runs[n];
      const left = offset + Math.max(0,start-base);
      const right = offset + Math.min(length,end-base);
      if (!edits.has(node)) edits.set(node,{start:left,end:left,parts:[]});
      const edit = edits.get(node);
      edit.parts.push(node.data.slice(edit.end,left));
      if (n === from) edit.parts.push(value);
      edit.end = right;
    }
  }
  return {edits,resume,changed};
}

function applySourceReplacement(edit) {
  const value = edit.parts.join(""), top = sourceField.scrollTop;
  sourceField.focus({preventScroll:true});
  sourceField.setSelectionRange(edit.start,edit.end);
  // One native edit keeps Replace All undoable with a single Ctrl+Z.
  if (!document.execCommand(value ? "insertText" : "delete",false,value)) {
    sourceField.setRangeText(value,edit.start,edit.end,"end");
    sourceField.dispatchEvent(new Event("input",{bubbles:true}));
  }
  sourceField.scrollTop = top;
}

function applyWritingReplacement(edits) {
  const body = writingBody(), editor = rich.vditor, selection = getSelection();
  body.focus({preventScroll:true});
  // Vditor inserts a temporary caret marker for undo. A node boundary
  // prevents that marker from splitting a text run before we edit it.
  const range = new Range();
  range.setStartBefore(edits.keys().next().value);
  range.collapse(true);
  selection.removeAllRanges();
  selection.addRange(range);
  editor.undo.addToUndoStack(editor);
  const empty = new Set();
  for (const [node,edit] of edits) {
    node.replaceData(edit.start,edit.end-edit.start,edit.parts.join(""));
    if (!node.data.replace(/\u200b/g,"")) empty.add(node.parentElement);
  }
  for (let el of empty) {
    while (el?.matches("a,strong,b,em,i,s,del,mark,sub,sup,span[data-note-font-size],code:not(pre > code)") &&
           !el.children.length && !el.textContent.replace(/\u200b/g,"")) {
      const parent = el.parentElement;
      el.remove();
      el = parent;
    }
    if (el?.matches("p,h1,h2,h3,h4,h5,h6") && !el.children.length && !el.textContent.replace(/\u200b/g,""))
      el.replaceChildren(document.createElement("br"));
  }
  commitWritingEdit();
}

function createDocumentFind() {
  const bar = byId("find-bar"), input = byId("find-input"), toggle = byId("find-open");
  const mirror = byId("find-source"), count = byId("find-count");
  const prev = byId("find-prev"), next = byId("find-next");
  const caseButton = byId("find-case"), regexButton = byId("find-regex"), error = byId("find-error");
  const replaceRow = byId("replace-row"), replaceToggle = byId("replace-toggle"), replacement = byId("replace-input");
  const one = byId("replace-one"), all = byId("replace-all");
  const point = byId("find-point");
  let pointRange = null;
  let index, results, total = 0, active = 0, query = "", painted = -1;
  let regex = false, sensitive = false, worker, workerCode, timeout, timer, generation = 0;

  function clearPaint() {
    point.hidden = true;
    pointRange = null;
    CSS.highlights?.delete("body-match");
    CSS.highlights?.delete("body-current");
    painted = -1;
  }

  // A textarea's text isn't addressable by DOM ranges. Draw the highlights
  // behind it in a non-editable layer using the same wrap width and padding.
  function syncMirror() {
    if (mirror.hidden) return;
    const width = sourceField.clientWidth + "px";
    if (mirror.style.width !== width) mirror.style.width = width;
    mirror.scrollTop = sourceField.scrollTop;
    mirror.scrollLeft = sourceField.scrollLeft;
  }
  const resize = new ResizeObserver(syncMirror);
  // Line anchors and lookarounds can match an insertion point with no
  // characters for the Highlight API to paint.
  function positionPoint() {
    if (!pointRange) return;
    const rect = pointRange.getBoundingClientRect();
    const box = (mode === "source" ? sourceField : writingBody()).getBoundingClientRect();
    point.hidden = !rect.height || rect.top < box.top || rect.bottom > box.bottom ||
      rect.left < box.left || rect.left > box.right;
    point.style.left = rect.left + "px";
    point.style.top = rect.top + "px";
    point.style.height = rect.height + "px";
  }
  window.addEventListener("scroll",positionPoint,true);
  window.addEventListener("resize",positionPoint);
  function buildIndex() {
    if (mode === "write") return findWritingText(writingBody());
    const text = sourceField.value, node = document.createTextNode(text + "\u200b");
    mirror.replaceChildren(node);
    mirror.hidden = false;
    syncMirror();
    resize.observe(sourceField);
    return {text,runs:[{node,start:0,offset:0,length:text.length}]};
  }

  function rangeAt(i) {
    const pos = i*results.stride;
    const start = results.bounds[pos], end = results.bounds[pos+1];
    const a = index.runs[findRun(index,start)];
    const b = end === start ? a : index.runs[findRun(index,end-1)];
    const range = new Range();
    range.setStart(a.node,a.offset + start-a.start);
    range.setEnd(b.node,b.offset + end-b.start);
    return range;
  }

  function reveal(range) {
    const source = mode === "source", field = source ? sourceField : writingBody();
    const rect = range.getBoundingClientRect(), bounds = field.getBoundingClientRect();
    if (!source) {
      for (let el = range.startContainer.parentElement; el && el !== field; el = el.parentElement) {
        if (!el.matches("table,pre") || el.scrollWidth <= el.clientWidth) continue;
        const box = el.getBoundingClientRect();
        if (rect.left < box.left || rect.right > box.right) el.scrollLeft += rect.left-box.left-20;
      }
    }
    if (rect.top < bounds.top+12 || rect.bottom > bounds.bottom-12)
      field.scrollTop += rect.top - bounds.top - field.clientHeight * .35;
    if (source) syncMirror();
  }

  function display(jump) {
    prev.disabled = next.disabled = one.disabled = all.disabled = !total;
    count.textContent = !query ? "" : total ? (active+1)+" / "+total : "无匹配";
    if (!total) return;
    const range = rangeAt(active);
    if (CSS.highlights) {
      // Bound the number of live DOM ranges for very common terms, without
      // truncating the count or restricting navigation to the painted group.
      const group = Math.floor(active / 1000);
      if (painted !== group) {
        const marks = new Highlight();
        for (let i = group*1000; i < Math.min(total,(group+1)*1000); i++) marks.add(rangeAt(i));
        CSS.highlights.set("body-match",marks);
        painted = group;
      }
      const highlight = new Highlight(range);
      highlight.priority = 1;
      CSS.highlights.set("body-current",highlight);
    } else if (mode === "source") sourceField.setSelectionRange(range.startOffset,range.endOffset);
    else {
      const selection = getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      input.focus({preventScroll:true});
    }
    if (jump) reveal(range);
    pointRange = range.collapsed ? range : null;
    point.hidden = true;
    positionPoint();
  }

  function cancelSearch() {
    generation++;
    clearTimeout(timer);
    clearTimeout(timeout);
    worker?.terminate();
    worker = timer = null;
    results = null;
    total = 0;
    clearPaint();
    prev.disabled = next.disabled = one.disabled = all.disabled = true;
    error.hidden = true;
    input.removeAttribute("aria-invalid");
    count.textContent = "";
  }

  function fail(message) {
    cancelSearch();
    input.setAttribute("aria-invalid","true");
    error.textContent = message;
    error.hidden = false;
  }

  // A pathological expression must not block editing or delay a newer query.
  async function search(jump,resume) {
    cancelSearch();
    if (bar.hidden) return;
    if (editingLocked) { schedule(jump); return; }
    if (input.value !== query) active = 0;
    query = input.value;
    if (!query) return;
    const token = generation;
    count.textContent = "查找中…";
    try {
      workerCode ??= scriptBytes("/find-worker.js");
      const code = await workerCode;
      if (token !== generation) return;
      index ??= buildIndex();
      if (!index.runs.length) { display(false); return; }
      const url = URL.createObjectURL(new Blob([code],{type:"text/javascript"}));
      try { worker = new Worker(url); }
      finally { URL.revokeObjectURL(url); }
      worker.onerror = worker.onmessageerror = () => {
        if (token === generation) fail("查找失败，请调整搜索内容。");
      };
      worker.onmessage = ({data}) => {
        if (token !== generation) return;
        clearTimeout(timeout);
        worker.terminate();
        worker = null;
        if (data.error) { fail(data.error); return; }
        results = data;
        total = data.bounds.length / data.stride;
        if (resume !== undefined) {
          active = 0;
          while (active < total && data.bounds[active*data.stride] < resume) active++;
        }
        if (active >= total) active = 0;
        display(jump);
      };
      timeout = setTimeout(() => fail("查找超时，请简化表达式。"),3000);
      worker.postMessage({text:index.text,breaks:index.breaks,query,regex,sensitive});
    } catch {
      if (token !== generation) return;
      workerCode = null;
      fail("无法加载查找组件，请重试。");
    }
  }
  function schedule(jump) {
    cancelSearch();
    timer = setTimeout(() => search(jump),jump ? 75 : 160);
  }
  function resetIndex() {
    index = null;
    clearPaint();
    if (!mirror.hidden) {
      resize.disconnect();
      mirror.hidden = true;
      mirror.replaceChildren();
    }
  }
  function invalidate() {
    if (bar.hidden) return;
    resetIndex();
    schedule(false);
  }
  const changes = new MutationObserver(records => {
    if (changedWriting(records)) invalidate();
  });
  function refresh() {
    if (bar.hidden) return;
    changes.disconnect();
    invalidate();
    if (mode === "write") changes.observe(writingBody(),{subtree:true,childList:true,characterData:true});
  }

  function setReplace(show) {
    replaceRow.hidden = !show;
    replaceToggle.setAttribute("aria-expanded",String(show));
  }

  function replace(allMatches) {
    if (editingLocked || composing || !total || !index || query !== input.value || replaceRow.hidden) return;
    if (mode === "write" ? changedWriting(changes.takeRecords()) : sourceField.value !== index.text) {
      invalidate();
      return;
    }
    const {edits,resume,changed} = replacementEdits(index,results,allMatches ? 0 : active,
      allMatches ? total : active+1,replacement.value,regex);
    if (changed) {
      clearPaint();
      if (mode === "source") applySourceReplacement(edits.get(mirror.firstChild));
      else applyWritingReplacement(edits);
      changes.takeRecords();
      resetIndex();
    }
    if (allMatches) {
      notice("已替换 " + changed + " 处");
      active = 0;
    }
    replacement.focus({preventScroll:true});
    search(!allMatches,allMatches ? undefined : resume);
  }

  function open(showReplace = false) {
    if (!current || editingLocked) return;
    let selected = "";
    if (!bar.contains(document.activeElement)) {
      if (mode === "source") selected = sourceField.value.slice(sourceField.selectionStart,sourceField.selectionEnd);
      else if (writingBody().contains(getSelection().anchorNode)) selected = getSelection().toString().replace(/\u200b/g,"");
    }
    if (selected && selected.length <= 256 && !/[\r\n]/.test(selected)) input.value = selected;
    setReplace(showReplace);
    if (bar.hidden) {
      bar.hidden = false;
      toggle.setAttribute("aria-expanded","true");
      refresh();
    }
    const focus = showReplace && input.value ? replacement : input;
    focus.focus({preventScroll:true});
    focus.select();
    search(true);
  }
  function close(restore = true) {
    if (bar.hidden) return;
    changes.disconnect();
    resetIndex();
    cancelSearch();
    active = 0;
    bar.hidden = true;
    toggle.setAttribute("aria-expanded","false");
    if (restore) focusBody();
  }
  function move(step) {
    if (editingLocked) return;
    if (timer || query !== input.value) { search(true); return; }
    if (!total) return;
    active = (active + step + total) % total;
    display(true);
  }
  function handleKey(e) {
    if (bar.hidden || e.altKey || e.ctrlKey || e.metaKey || e.target.closest("dialog")) return false;
    if (e.key === "Escape" && (bar.contains(e.target) || byId("document-panel").contains(e.target))) close();
    else if (e.key === "Tab" && !e.shiftKey && e.target === input && !replaceRow.hidden) replacement.focus();
    else if (e.key === "Tab" && e.shiftKey && e.target === replacement) input.focus();
    else if (e.key === "Enter" && e.target === replacement) replace(false);
    else if (e.key === "F3" || (e.key === "Enter" && e.target === input)) move(e.shiftKey ? -1 : 1);
    else return false;
    return true;
  }

  toggle.onclick = () => open();
  replaceToggle.onclick = () => {
    setReplace(replaceRow.hidden);
    (replaceRow.hidden || !input.value ? input : replacement).focus();
  };
  caseButton.onclick = () => {
    sensitive = !sensitive;
    caseButton.setAttribute("aria-pressed",String(sensitive));
    active = 0;
    search(true);
    input.focus();
  };
  regexButton.onclick = () => {
    regex = !regex;
    regexButton.setAttribute("aria-pressed",String(regex));
    input.placeholder = regex ? "输入正则表达式" : "查找正文";
    replacement.placeholder = regex ? "替换为，支持 $1、$2 和 $&" : "替换为，留空则删除匹配文本";
    active = 0;
    search(true);
    input.focus();
  };
  one.onclick = () => replace(false);
  all.onclick = () => replace(true);
  byId("find-close").onclick = () => close();
  for (const button of [prev,next]) button.onmousedown = event => event.preventDefault();
  prev.onclick = () => move(-1);
  next.onclick = () => move(1);
  input.oninput = event => { if (!event.isComposing) schedule(true); };
  input.oncompositionend = () => schedule(true);
  sourceField.addEventListener("input",invalidate);
  sourceField.addEventListener("scroll",syncMirror,{passive:true});
  return {open,close,refresh,handleKey};
}
