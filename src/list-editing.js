"use strict";

function taskCheckbox(item) {
  return item.querySelector(":scope > input[type=checkbox],:scope > p:first-child > input[type=checkbox]");
}

// Lute parses an empty `- [ ]` as a literal item and can omit the task class on mixed lists.
function normalizeTaskMarkup(html, readOnly = false) {
  if (!html.includes("<li")) return html;
  function taskClass(attrs) {
    if (/\bclass="(?:[^"]*\s)?vditor-task(?:\s|")/.test(attrs)) return attrs;
    return attrs.includes(' class="') ? attrs.replace(' class="',' class="vditor-task ') : attrs + ' class="vditor-task"';
  }
  return html.replace(/<li\b([^>]*)>(\s*(?:<p\b[^>]*>\s*)?)(<wbr>\s*)?(\[[ xX]\])(<wbr>)?(?=\s*(?:<\/(?:p|li)>|<[ou]l\b))/g,
    (_,attrs,head,before,mark,after) => `<li${taskClass(attrs)}>${head}<input type="checkbox"${mark === "[ ]" ? "" : " checked"}${readOnly ? " disabled" : ""}> ${before || after || ""}<br>`)
    .replace(/<li\b([^>]*)>(\s*(?:<p\b[^>]*>\s*)?(?:<wbr>\s*)?<input\b[^>]*\btype="checkbox"[^>]*>)/g,
      (_,attrs,head) => `<li${taskClass(attrs)}>${head}`);
}

function listItemAt(node) {
  const element = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
  if (!element || element.closest("td,th,.vditor-wysiwyg__block,[data-type=footnotes-block],[contenteditable=false]")) return null;
  const item = element.closest("li");
  return item?.parentElement.matches("ul,ol") ? item : null;
}

function listMarker(list) {
  return list.dataset.marker?.at(-1) || (list.tagName === "OL" ? "." : "-");
}

function matchList(list, source, previous, item) {
  return previous && list?.tagName === source.tagName && listMarker(list) === listMarker(source) &&
    Boolean(taskCheckbox(previous)) === Boolean(taskCheckbox(item));
}

function renumberList(list) {
  if (list.tagName !== "OL") return;
  const start = Number.parseInt(list.getAttribute("start") ?? list.dataset.marker,10);
  const first = Number.isNaN(start) ? 1 : start;
  const marker = listMarker(list);
  list.dataset.marker = first + marker;
  Array.from(list.children).forEach((item,index) => { item.dataset.marker = (first+index) + marker; });
}

function cloneList(list, start = 1) {
  const copy = list.cloneNode(false);
  if (copy.tagName === "OL") {
    copy.setAttribute("start", String(start));
    copy.dataset.marker = start + listMarker(list);
  }
  return copy;
}

function firstListNumber(item) {
  const start = Number.parseInt(item.dataset.marker,10);
  return Number.isNaN(start) ? 1 : start;
}

function changeListIndent(first, last, outdent) {
  const source = first.parentElement;
  const parent = source.parentElement.closest("li");
  const previousList = source.previousElementSibling;
  const previous = first.previousElementSibling || (previousList?.matches("ul,ol") ? previousList.lastElementChild : null);
  if (outdent ? !parent || parent !== source.parentElement : !previous) return;

  const moving = [];
  for (let item = first; item; item = item.nextElementSibling) {
    moving.push(item);
    if (item === last) break;
  }
  const editor = rich.vditor;
  editor.undo.addToUndoStack(editor);
  const selection = getSelection();
  const {anchorNode,anchorOffset,focusNode,focusOffset} = selection;
  let target;
  if (!outdent) {
    const nested = previous.lastElementChild;
    target = matchList(nested,source,nested?.lastElementChild,first) ? nested : cloneList(source);
    if (target !== nested) previous.append(target);
    target.append(...moving);
  } else {
    if (last.nextElementSibling) {
      const remaining = cloneList(source);
      while (last.nextElementSibling) remaining.append(last.nextElementSibling);
      renumberList(remaining);
      last.append(remaining);
    }
    const outer = parent.parentElement;
    if (matchList(outer,source,parent,first)) {
      target = outer;
      parent.after(...moving);
    } else {
      const siblings = parent.nextElementSibling;
      target = cloneList(source);
      outer.after(target);
      target.append(...moving);
      if (siblings) {
        const tail = cloneList(outer,firstListNumber(siblings));
        while (parent.nextElementSibling) tail.append(parent.nextElementSibling);
        target.after(tail);
      }
    }
  }
  if (!source.childElementCount) source.remove();
  else renumberList(source);
  renumberList(target);
  selection.setBaseAndExtent(anchorNode,anchorOffset,focusNode,focusOffset);
  commitWritingEdit();
}

function ensureTaskLine(box) {
  if (box.nextSibling?.nodeType !== Node.TEXT_NODE) box.after(document.createTextNode(" "));
  const text = box.nextSibling;
  if (!text.length) text.data = " ";
  if (!text.data.trim() && (!text.nextSibling || text.nextSibling.matches?.("ul,ol")))
    text.after(document.createElement("br"));
}

function enterTaskItem(item, caret) {
  const box = taskCheckbox(item);
  const range = caret.cloneRange();
  const afterBox = document.createRange();
  afterBox.setStartAfter(box); afterBox.collapse(true);
  if (range.compareBoundaryPoints(Range.START_TO_START,afterBox) < 0) {
    if (range.compareBoundaryPoints(Range.END_TO_END,afterBox) < 0) range.setEndAfter(box);
    range.setStartAfter(box);
  }
  const editor = rich.vditor;
  editor.undo.addToUndoStack(editor);
  range.deleteContents();
  const nested = Array.from(item.childNodes).find((node,index) => node.matches?.("ul,ol") && range.comparePoint(item,index) >= 0);
  if (nested) range.setEndBefore(nested);
  else range.setEnd(item,item.childNodes.length);

  const next = item.cloneNode(false);
  next.append(range.extractContents());
  let line = next;
  if (box.parentElement !== item) {
    line = next.firstElementChild?.matches("p") ? next.firstElementChild : emptyParagraph();
    if (!line.parentNode) next.prepend(line);
  }
  const unchecked = box.cloneNode(false);
  unchecked.removeAttribute("checked"); unchecked.checked = false;
  line.prepend(unchecked);
  ensureTaskLine(box); ensureTaskLine(unchecked);
  item.after(next);
  renumberList(next.parentElement);
  const text = unchecked.nextSibling;
  getSelection().collapse(text,text.data.startsWith(" ") ? 1 : 0);
  commitWritingEdit();
}

function handleListKeys(event, editor) {
  if (!current || mode !== "write" || editingLocked || composing || event.isComposing ||
      event.ctrlKey || event.metaKey || event.altKey || (event.key !== "Tab" && (event.key !== "Enter" || event.shiftKey))) return;
  const selection = getSelection();
  if (!selection.rangeCount) return;
  const range = selection.getRangeAt(0);
  if (!editor.contains(range.commonAncestorContainer)) return;
  const first = listItemAt(range.startContainer), last = listItemAt(range.endContainer);
  if (!first) return;
  if (event.key === "Enter" && (first !== last || !taskCheckbox(first))) return;
  event.preventDefault(); event.stopImmediatePropagation();
  if (event.key === "Enter") enterTaskItem(first,range);
  else if (first.parentElement === last?.parentElement) changeListIndent(first,last,event.shiftKey);
}
