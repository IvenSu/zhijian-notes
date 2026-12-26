"use strict";

const blockFormats = {
  p:["¶","段落"], h1:["H1","一级标题"], h2:["H2","二级标题"], h3:["H3","三级标题"],
  h4:["H4","四级标题"], h5:["H5","五级标题"], h6:["H6","六级标题"],
  ul:["•","无序列表"], ol:["1.","有序列表"], task:["☑","任务列表"],
  quote:["❝","引用"], code:["</>","代码块"], table:["▦","表格"], formula:["∑","公式块"], hr:["─","分割线"]
};
let activeBlock = null, blockFrame = 0, linkTimer = 0, menuRange = null, markedList = null;
function writingBody() { return rich.vditor.wysiwyg.element; }

// Vditor 4 clones the entire tree to normalize rendered math/diagram previews
// in undo records. Plain documents can use exactly the same HTML and caret
// marker without a clone. Leave preview normalization to Vditor.
function installWritingHistory(editor) {
  const undo = editor.undo, original = undo?.addCaret;
  if (typeof original !== "function") return;
  undo.addCaret = function(state,restore) {
    const body = state.wysiwyg?.element;
    if (state.currentMode !== "wysiwyg" || !body?.classList.contains("virtual-writing") ||
        body.querySelector('.vditor-wysiwyg__preview[data-render="1"],.vditor-wbr')) {
      return original.call(this,state,restore);
    }
    const selection = getSelection();
    if (!selection.rangeCount || body.querySelector("wbr")) return body.innerHTML;
    const range = selection.getRangeAt(0);
    if (!body.contains(range.startContainer)) return body.innerHTML;
    const saved = range.cloneRange();
    const marker = document.createElement("wbr");
    try {
      range.insertNode(marker);
      return body.innerHTML;
    } finally {
      marker.remove();
      if (restore) {
        selection.removeAllRanges();
        selection.addRange(saved);
      }
    }
  };
}

function writingBlock(node) {
  const el = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
  if (!el || !writingBody().contains(el)) return null;
  return el.closest("hr[data-block],table[data-block],.vditor-wysiwyg__block:is([data-type=code-block],[data-type=html-block]),.vditor-wysiwyg__block[data-type=math-block]") ||
    el.closest("ul,ol,blockquote") || el.closest("p,h1,h2,h3,h4,h5,h6");
}
function blockFormat(node) {
  if (node.tagName === "UL" && node.children.length && Array.from(node.children).every(item =>
    taskCheckbox(item))) return "task";
  if (node.tagName === "BLOCKQUOTE") return "quote";
  if (node.matches(codeBlockSelector)) return "code";
  if (node.matches("div[data-type=math-block]")) return "formula";
  return node.tagName.toLowerCase();
}
function closeBlockMenu(restore = false) {
  byId("block-menu").hidden = true;
  byId("block-formats").hidden = true;
  byId("block-menu").querySelector("[data-action=convert]").setAttribute("aria-expanded","false");
  byId("block-tag").setAttribute("aria-expanded","false");
  if (markedList) {
    markedList.classList.remove("format-selection");
    if (restore && menuRange?.startContainer.isConnected) {
      writingBody().focus({preventScroll:true});
      getSelection().removeAllRanges(); getSelection().addRange(menuRange);
    }
  }
  markedList = menuRange = null;
}
function positionBlockTag() {
  const tag = byId("block-tag");
  if (!rich || mode !== "write" || richHost.hidden || !activeBlock?.isConnected) { tag.hidden = true; closeBlockMenu(); return; }
  const rect = activeBlock.getBoundingClientRect(), body = writingBody().getBoundingClientRect();
  const top = Math.max(body.top,rect.top + Math.min(5,rect.height/8));
  if (rect.bottom < top+3 || top > body.bottom-18) { tag.hidden = true; closeBlockMenu(); return; }
  const [symbol,label] = blockFormats[blockFormat(activeBlock)] || blockFormats.p;
  tag.textContent = symbol;
  tag.title = label + " · 区块操作";
  tag.setAttribute("aria-label", tag.title);
  tag.hidden = false;
  tag.style.top = top+"px";
  tag.style.left = Math.max(byId("format-bar").getBoundingClientRect().left+1, body.left-19)+"px";
  if (!byId("block-menu").hidden) {
    placePopup(byId("block-menu"),tag);
    if (!byId("block-formats").hidden) positionFormatMenu();
  }
}
function followBlock() {
  if (blockFrame) return;
  blockFrame = requestAnimationFrame(() => {
    blockFrame = 0;
    if (rich && !richHost.hidden && mode === "write" && byId("block-menu").hidden) {
      const found = writingBlock(getSelection()?.focusNode);
      activeBlock = found || (document.activeElement === byId("block-tag") ? activeBlock : null);
    }
    positionBlockTag();
  });
}

function blockContent(block, kind) {
  if (kind === "code" || kind === "formula") return block.querySelector("pre code")?.textContent.replace(/\n$/, "") || "";
  if (kind === "table") return Array.from(block.rows, r => Array.from(r.cells, c => c.innerText).join(" · ")).join("\n");
  const copy = block.cloneNode(true);
  if (kind === "quote") return rich.vditor.lute.VditorDOM2Md(copy.innerHTML).trimEnd();
  const paragraph = document.createElement("p");
  paragraph.append(...Array.from(copy.childNodes));
  return rich.vditor.lute.VditorDOM2Md(paragraph.outerHTML).trim();
}

function paragraphConversion(block, old, type) {
  const contents = blockContent(block, old);
  const lines = contents.split("\n");
  let md = contents;
  if (/^h[1-6]$/.test(type)) md = "#".repeat(Number(type[1]))+" "+lines[0] + (lines.length>1 ? "\n\n"+lines.slice(1).join("\n") : "");
  else if (type === "quote") md = lines.map(line => "> "+line).join("\n");
  else if (type === "code") {
    const fence = "~".repeat(Math.max(3,...Array.from(contents.matchAll(/^~+/gm), m => m[0].length+1)));
    md = fence+"\n"+contents+"\n"+fence;
  } else if (["ul","ol","task"].includes(type)) {
    const items = lines.filter(line => line.trim());
    md = (items.length ? items : [""]).map((line,i) =>
      (type === "task" ? "- [ ] " : type === "ol" ? (i+1)+". " : "- ")+line).join("\n");
  } else if (old === "code" || old === "formula" || old === "table") {
    // Keep literal strings such as "#include" and "**" as text when leaving a code block.
    md = lines.map(line => line.replace(/([\\\x60*_{}\[\]<>#+.!|~>-])/g,"\\$1")).join("  \n");
  }
  const template = document.createElement("template");
  template.innerHTML = rich.vditor.lute.Md2VditorDOM(md) || '<p data-block="0"><br></p>';
  return template.content;
}

// Operate on direct items only. A nested list keeps its own markers and hierarchy.
function listConversion(list, type) {
  const fragment = document.createDocumentFragment();
  if (["ul","ol","task"].includes(type)) {
    const skeleton = document.createElement("template");
    skeleton.innerHTML = rich.vditor.lute.Md2VditorDOM((type === "ol" ? "1. " : type === "task" ? "- [ ] " : "- ")+"item");
    const next = skeleton.content.firstElementChild, example = next.firstElementChild;
    const marker = example.dataset.marker, checkbox = example.querySelector("input");
    example.remove();
    if (list.hasAttribute("data-tight")) next.dataset.tight = list.dataset.tight;
    else delete next.dataset.tight;
    for (const item of list.children) {
      const copy = item.cloneNode(true);
      const existing = taskCheckbox(copy);
      const checked = existing?.checked;
      existing?.remove();
      if (type === "ol") copy.dataset.marker = (next.children.length+1)+".";
      else if (marker) copy.dataset.marker = marker;
      else delete copy.dataset.marker;
      copy.classList.toggle("vditor-task",type === "task");
      if (checkbox) {
        const box = checkbox.cloneNode(true);
        box.toggleAttribute("checked",!!checked);
        (copy.querySelector(":scope > p:first-child") || copy).prepend(box);
      }
      next.append(copy);
    }
    fragment.append(next);
    return fragment;
  }
  if (type === "code") {
    const code = document.createElement("template");
    const source = rich.vditor.lute.VditorDOM2Md(list.outerHTML).trimEnd();
    const fence = "~".repeat(Math.max(3,...Array.from(source.matchAll(/~+/g), m=>m[0].length+1)));
    code.innerHTML = rich.vditor.lute.Md2VditorDOM(fence+"\n"+source+"\n"+fence);
    return code.content;
  }
  const parent = type === "quote" ? document.createElement("blockquote") : fragment;
  if (type === "quote") { parent.dataset.block = "0"; fragment.append(parent); }
  for (const item of list.children) {
    let paragraph = null, first = true;
    function newParagraph() {
      paragraph = document.createElement(first && /^h[1-6]$/.test(type) ? type : "p");
      paragraph.dataset.block = "0"; parent.append(paragraph); first = false;
    }
    for (const child of item.childNodes) {
      if (child.matches?.("input[type=checkbox]")) continue;
      if (child.matches?.("p")) {
        newParagraph();
        const copy = child.cloneNode(true);
        copy.querySelector(":scope > input[type=checkbox]")?.remove();
        paragraph.append(...Array.from(copy.childNodes)); paragraph = null;
      } else if (child.matches?.("ul,ol,blockquote,table,div,pre,h1,h2,h3,h4,h5,h6,hr")) {
        parent.append(child.cloneNode(true)); paragraph = null;
      } else {
        if (!paragraph && child.nodeType===Node.TEXT_NODE && !child.textContent.trim()) continue;
        if (!paragraph) newParagraph();
        paragraph.append(child.cloneNode(true));
      }
    }
    if (first && !item.textContent.trim() && !item.querySelector("ul,ol")) { newParagraph(); paragraph.append(document.createElement("br")); }
  }
  return fragment;
}

function convertBlock(block, type) {
  if (!block?.isConnected || editingLocked || composing) return;
  const old = blockFormat(block);
  if (old === type) return;
  const content = block.matches("ul,ol") ? listConversion(block,type) : paragraphConversion(block,old,type);
  const first = content.firstElementChild;
  if (!first) return;
  rich.vditor.undo.addToUndoStack(rich.vditor);
  block.replaceWith(content);
  finishBlockEdit(first);
}

function finishBlockEdit(block) {
  const focus = block.querySelector("li,pre code,td,th,p") || block;
  const range = document.createRange(); range.selectNodeContents(focus); range.collapse(true);
  writingBody().focus({preventScroll:true});
  getSelection().removeAllRanges(); getSelection().addRange(range);
  commitWritingEdit();
}

function commitWritingEdit() {
  const editor = rich.vditor;
  clearTimeout(editor.wysiwyg.afterRenderTimeoutId);
  editor.undo.addToUndoStack(editor);
  activeBlock = writingBlock(getSelection().focusNode);
  readRich();
  if (current && richOwner === current) current.view.checkpoint = current.text;
  scheduleOutline(0); scheduleTableLayout();
  writingBody().dispatchEvent(new KeyboardEvent("keyup",{key:"ArrowRight",bubbles:true}));
}

function emptyParagraph() {
  const p = document.createElement("p"); p.dataset.block = "0"; p.append(document.createElement("br"));
  return p;
}

function editBlock(block, action) {
  if (!block?.isConnected || editingLocked || composing) return;
  if (action === "copy") {
    let markdown = rich.vditor.lute.VditorDOM2Md(block.outerHTML);
    const widths = tableViews.get(block)?.widths;
    if (widths) markdown = tableWidthComment(widths)+"\n\n"+markdown;
    copyWritingText(markdown);
    return;
  }
  rich.vditor.undo.addToUndoStack(rich.vditor);
  if (action === "delete") {
    let next = [block.nextElementSibling,block.previousElementSibling].find(node =>
      node?.matches("[data-block],p,ul,ol,blockquote,h1,h2,h3,h4,h5,h6"));
    if (!next) { next = emptyParagraph(); block.after(next); }
    block.remove(); finishBlockEdit(next);
  } else {
    const p = emptyParagraph();
    if (action === "above") block.before(p); else block.after(p);
    finishBlockEdit(p);
  }
}

function copyWritingText(text) {
  if (text) request("copyText",{text}).then(() => notice("已复制")).catch(e => notice(e.message,true));
}

function positionFormatMenu() {
  const menu = byId("block-formats"), rect = byId("block-menu").getBoundingClientRect();
  const row = byId("block-menu").querySelector("[data-action=convert]").getBoundingClientRect();
  const left = rect.right + menu.offsetWidth <= innerWidth-4 ? rect.right-1 : rect.left-menu.offsetWidth+1;
  menu.style.left = Math.max(4,left)+"px";
  menu.style.top = Math.max(4,Math.min(row.top-4,innerHeight-menu.offsetHeight-4))+"px";
}

function initBlockMenus(editor) {
  const tag=byId("block-tag"), menu=byId("block-menu"), formats=byId("block-formats");
  const convert=menu.querySelector("[data-action=convert]");
  function showFormats(focus) {
    formats.hidden = false; convert.setAttribute("aria-expanded","true"); positionFormatMenu();
    if (focus) (formats.querySelector('[aria-checked="true"]') || formats.firstElementChild).focus();
  }
  tag.onmousedown = e => e.preventDefault();
  tag.onclick = () => {
    if (!menu.hidden) { closeBlockMenu(true); return; }
    const block=activeBlock;
    if (!block?.isConnected || editingLocked) return;
    const selection=getSelection();
    if (block.matches("ul,ol")) {
      menuRange = selection.rangeCount ? selection.getRangeAt(0).cloneRange() : null;
      const group=document.createRange(); group.selectNodeContents(block);
      selection.removeAllRanges(); selection.addRange(group);
      markedList=block; markedList.classList.add("format-selection");
    }
    const old = blockFormat(block);
    formats.replaceChildren();
    for (const [type,[symbol,label]] of Object.entries(blockFormats)) {
      if (["table","formula","hr"].includes(type)) continue;
      const button=document.createElement("button"), mark=document.createElement("span");
      mark.textContent=symbol; mark.className="format-symbol";
      button.append(mark,label); button.dataset.format=type;
      button.setAttribute("role","menuitemradio"); button.setAttribute("aria-checked",String(type===old));
      button.onclick=()=>{ closeBlockMenu(true); convertBlock(block,type); };
      formats.append(button);
    }
    placePopup(menu,tag); tag.setAttribute("aria-expanded","true"); menu.firstElementChild.focus();
  };
  menu.onpointerover = e => {
    const button=e.target.closest("button");
    if (!button) return;
    if (button===convert) showFormats(false);
    else { formats.hidden=true; convert.setAttribute("aria-expanded","false"); }
  };
  menu.onclick = e => {
    const button=e.target.closest("[data-action]");
    if (!button) return;
    if (button===convert) { showFormats(true); return; }
    const block=activeBlock; closeBlockMenu(true); editBlock(block,button.dataset.action);
  };
  for (const panel of [menu,formats]) {
    panel.onmousedown = e => e.preventDefault();
    panel.onkeydown = e => {
      const buttons=[...panel.querySelectorAll("button")], i=buttons.indexOf(document.activeElement);
      if (e.key==="ArrowDown" || e.key==="ArrowUp") {
        e.preventDefault(); buttons[(i+(e.key==="ArrowDown"?1:-1)+buttons.length)%buttons.length].focus();
      } else if (panel===menu && e.key==="ArrowRight" && document.activeElement===convert) {
        e.preventDefault(); showFormats(true);
      } else if (panel===formats && (e.key==="ArrowLeft" || e.key==="Escape")) {
        e.stopPropagation(); e.preventDefault(); formats.hidden=true; convert.setAttribute("aria-expanded","false"); convert.focus();
      } else if (e.key==="Escape") {
        e.preventDefault(); closeBlockMenu(true); tag.focus();
      } else if (e.key==="Delete") {
        e.preventDefault(); const block=activeBlock; closeBlockMenu(true); editBlock(block,"delete");
      }
    };
  }
  document.addEventListener("pointerdown",e=>{ if (!e.target.closest("#block-tag,#block-menu,#block-formats")) closeBlockMenu(); });
  document.addEventListener("focusin",e=>{ if (!menu.hidden && !e.target.closest("#block-tag,#block-menu,#block-formats")) closeBlockMenu(); });
  document.addEventListener("keydown",e=>{
    if (e.isComposing || composing || editingLocked || e.key!=="Enter" || !e.ctrlKey || e.altKey) return;
    if (!editor.contains(e.target) && !menu.contains(e.target) && !formats.contains(e.target)) return;
    const block = menu.hidden ? writingBlock(getSelection().focusNode) : activeBlock;
    if (!block) return;
    e.preventDefault(); e.stopImmediatePropagation(); closeBlockMenu(true); editBlock(block,e.shiftKey?"above":"below");
  },true);
}

function linkAddress(value) {
  try {
    const input = value.trim();
    const url = new URL(/^www\./i.test(input) ? "https://"+input : input);
    return ["http:","https:"].includes(url.protocol) ? url.href : null;
  } catch (_) { return null; }
}
function headingFragment(entries,id) {
  const key = id.normalize().toLowerCase();
  const used = new Map();
  let fallback;
  for (const {node,label} of entries) {
    if (node.id === id || label === id) return node;
    const base = label.normalize().toLowerCase().replace(/[^\p{L}\p{N}\p{M}_\s-]/gu,"").trim().replace(/\s/g,"-");
    let slug = base, index = used.get(base) || 0;
    while (used.has(slug)) slug = base + "-" + (++index);
    used.set(base,index);
    used.set(slug,0);
    if (slug === key) return node;
    if (!fallback && node.id.replace(/^wysiwyg-/,"").toLowerCase() === key) fallback = node;
  }
  return fallback;
}

function writingFragment(id) {
  const editor = writingBody();
  const tpl = document.createElement("template");
  // Only inspect real HTML tokens. An example anchor inside a code fence
  // or an isolated HTML preview must not shadow the document's own links.
  for (const tag of editor.querySelectorAll('code[data-type="html-inline"],a[id],a[name]')) {
    let anchor = tag;
    if (tag.tagName === "CODE") {
      const literal = tag.textContent.replace(/\u200b/g,"").trim();
      if (!/^<a\s/i.test(literal)) continue;
      tpl.innerHTML = literal;
      anchor = tpl.content.firstElementChild;
    }
    if (anchor?.id !== id && anchor?.getAttribute("name") !== id) continue;
    const marker = tag.closest("p.md-anchor");
    if (!marker) return tag.closest("[data-block]") || tag;
    let target = marker.nextElementSibling;
    while (target?.matches("p.md-anchor")) target = target.nextElementSibling;
    return target || marker.previousElementSibling;
  }
  return headingFragment(richHeadings(),id);
}

function openWritingLink(anchor) {
  const value = anchor.getAttribute("href") || "";
  if (value.startsWith("#")) {
    if (editingLocked || mode !== "write") return;
    let id = value.slice(1);
    try { id = decodeURIComponent(id); } catch { /* A literal percent is valid in an HTML ID. */ }
    const target = id ? writingFragment(id) : writingBody().firstElementChild;
    if (!target) { notice("未找到文内位置 " + value); return; }
    jumpScrollTop = null;
    scrollWritingTo(target);
    scheduleScrollHighlight();
    return;
  }
  const url = linkAddress(value);
  if (url) request("openLink",{text:url}).catch(e => notice(e.message));
}

function editWritingLink(range) {
  const dialog = byId("link-dialog"), address = byId("link-url"), label = byId("link-text");
  const start = range.startContainer;
  const anchor = (start.nodeType === 1 ? start : start.parentElement).closest("a");
  const original = range.toString();
  label.value = anchor?.textContent || original;
  address.value = anchor?.getAttribute("href") || linkAddress(original) || "";
  address.setCustomValidity("");
  address.oninput = () => address.setCustomValidity("");
  byId("link-title").textContent = anchor ? "编辑链接" : "插入链接";
  dialog.showModal(); address.focus(); address.select();
  function restore() {
    writingBody().focus({preventScroll:true});
    const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range);
  }
  dialog.oncancel = e => { e.preventDefault(); dialog.close(); restore(); };
  byId("link-cancel").onclick = () => { dialog.close(); restore(); };
  byId("link-form").onsubmit = e => {
    e.preventDefault();
    const raw = address.value.trim(), scheme = raw.match(/^([a-z][a-z0-9+.-]*):/i);
    const url = linkAddress(raw) || ((!scheme || /^(mailto|tel)$/i.test(scheme[1])) ? raw : null);
    if (!url) { address.setCustomValidity("请输入有效的网页地址、相对路径或章节链接。"); address.reportValidity(); return; }
    dialog.close(); restore();
    rich.vditor.undo.addToUndoStack(rich.vditor);
    const a = anchor || document.createElement("a");
    if (!anchor) {
      if (!range.collapsed && label.value === original) a.append(range.extractContents());
      else { range.deleteContents(); a.textContent = label.value || raw; }
      range.insertNode(a);
    } else if (label.value !== anchor.textContent) a.textContent = label.value || raw;
    a.setAttribute("href",url); delete a.dataset.autoLink;
    range.setStartAfter(a); range.collapse(true); restore();
    rich.vditor.undo.addToUndoStack(rich.vditor);
    readRich();
  };
}

function writingToolbarClick(event) {
  const button = event.target.closest("[data-type],[data-tag]");
  if (!button || mode !== "write" || editingLocked || composing) return;
  const range = writingRange();
  if (!range) return;
  if (button.dataset.type === "link") {
    if (button.classList.contains("vditor-menu--disabled")) return;
    event.preventDefault(); event.stopImmediatePropagation(); editWritingLink(range.cloneRange()); return;
  }
  const block = writingBlock(range.commonAncestorContainer);
  if (!block?.matches("ul,ol")) return;
  const type = {list:"ul","ordered-list":"ol",check:"task",quote:"quote",code:"code"}[button.dataset.type] ||
    (/^(p|h[1-6])$/.test(button.dataset.tag) ? button.dataset.tag : null);
  if (!type) return;
  event.preventDefault(); event.stopImmediatePropagation();
  if (button.dataset.tag) button.closest(".vditor-hint").style.display = "none";
  convertBlock(block, blockFormat(block) === type ? "p" : type);
}

function linkifyText(root, preserveSelection = true) {
  if (!root?.isConnected || !writingParser || composing) return false;
  // The document loader already checked the source. Avoid flattening the DOM again.
  if (preserveSelection && !/(?:https?:\/\/|www\.)/i.test(root.textContent)) return false;
  let modified = false;
  const selection = preserveSelection ? getSelection() : null;
  const caretNode = selection?.isCollapsed ? selection.anchorNode : null;
  const caretOffset = caretNode ? selection.anchorOffset : -1;
  const selectedRange = selection && !selection.isCollapsed && selection.rangeCount ? selection.getRangeAt(0) : null;
  const source = document.createTreeWalker(root,NodeFilter.SHOW_TEXT);
  const targets = [];
  for (let node = source.nextNode(); node; node=source.nextNode()) {
    if (!/(?:https?:\/\/|www\.)/i.test(node.data) || node.parentElement.closest("a,code,pre:not(.vditor-reset),[data-type$='-block'],.vditor-wysiwyg__preview")) continue;
    targets.push(node);
  }
  for (const node of targets) {
    if (selectedRange?.intersectsNode(node)) continue;
    const matches = writingParser.linkify.match(node.data);
    if (!matches) continue;
    const fragment = document.createDocumentFragment(), pieces = [];
    let end = 0;
    function part(value, link) {
      const text = document.createTextNode(value);
      pieces.push(text);
      if (link) {
        const a = document.createElement("a");
        a.href = link; a.dataset.autoLink = "1"; a.append(text); fragment.append(a);
      } else fragment.append(text);
    }
    for (const match of matches) {
      if (!/^(?:https?:\/\/|www\.)/i.test(match.raw)) continue;
      const value=match.raw.split(/[，。；！？、」』]/u)[0], url=linkAddress(value);
      if (!url) continue;
      part(node.data.slice(end,match.index),null); part(value,url); end=match.index+value.length;
    }
    if (!end) continue;
    part(node.data.slice(end),null);
    node.replaceWith(fragment);
    modified = true;
    if (node === caretNode) {
      let offset = caretOffset;
      for (const text of pieces) {
        if (offset<=text.length) { selection.collapse(text,offset); break; }
        offset-=text.length;
      }
    }
  }
  return modified;
}

function linkifyCurrentBlock() {
  if (!rich || mode !== "write" || richHost.hidden || composing) return;
  const caret = getSelection().focusNode;
  const element = caret?.nodeType === Node.ELEMENT_NODE ? caret : caret?.parentElement;
  const block = element && writingBody().contains(element) && (element.closest("li") || writingBlock(caret));
  if (block) {
    let modified = linkifyText(block);
    for (const a of block.querySelectorAll("a[data-auto-link]")) {
      const url = linkAddress(a.textContent);
      if (url && a.href !== url) { a.href = url; modified = true; }
    }
    if (modified) readRich();
  }
}

function recognizeEnteredRows() {
  if (composing || editingLocked || mode !== "write") return;
  const editor=writingBody(), range=getSelection().rangeCount && getSelection().getRangeAt(0);
  if (!range || !range.collapsed || !editor.contains(range.startContainer)) return;
  const paragraph=writingBlock(range.startContainer);
  if (!paragraph || paragraph.tagName!=="P" || paragraph.parentElement!==editor) return;
  const pieces=[];
  const visible = p => p.innerText.replace(/\u200b/g,"").trim();
  let block=visible(paragraph) ? paragraph : paragraph.previousElementSibling;
  while (block?.tagName==="P" && /[\t|　]| {2,}|\shttps?:\/\/|(?:链接|网址|URL|link)\s*$/i.test(visible(block))) {
    pieces.unshift(block); block=block.previousElementSibling;
  }
  if (!pieces.length) return;
  const previousTable = block?.matches("table[data-block]") ? block : null;
  const header = previousTable && Array.from(previousTable.rows[0].cells, cell=>cell.textContent.trim());
  const plain = (header ? header.join("\t")+"\n" : "") + pieces.map(p=>p.innerText.replace(/\u200b/g,"")).join("\n");
  const result=recognizeTables(plain);
  if (result===plain) return;
  const parsed=markdownBlocks(result);
  if (parsed[0]?.type!=="table_open" || parsed.at(-1)?.type!=="table_close") return;
  const template=document.createElement("template");
  template.innerHTML=rich.vditor.lute.Md2VditorDOM(result);
  const table=template.content.querySelector("table");
  if (!table) return;
  rich.vditor.undo.addToUndoStack(rich.vditor);
  if (previousTable) {
    const target = previousTable.tBodies[0] || previousTable.createTBody();
    target.append(...Array.from(table.tBodies[0].rows));
  } else pieces[0].before(table);
  pieces.forEach(p=>p.remove());
  if (!paragraph.isConnected) {
    const next=document.createElement("p"); next.dataset.block="0"; next.append(document.createElement("br"));
    (previousTable || table).after(next); getSelection().collapse(next,0);
  }
  linkifyText(previousTable || table);
  rich.vditor.undo.addToUndoStack(rich.vditor);
  readRich(); scheduleTableLayout();
}

function initWriting(editor) {
  editor.addEventListener("click",event => {
    const anchor = event.target.closest('a[href^="#"]');
    if (!anchor || event.button !== 0 || anchor.closest(".vditor-wysiwyg__preview,.diagram-preview")) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    openWritingLink(anchor);
  },true);
  initTables(editor);
  initFontSizes();
  formatBar.addEventListener("click",writingToolbarClick,true);
  editor.addEventListener("keydown",event => {
    handleListKeys(event,editor);
    if (event.code !== "Digit7" || !event.ctrlKey || !event.shiftKey || event.altKey || event.isComposing || composing) return;
    event.preventDefault(); event.stopImmediatePropagation();
    formatBar.querySelector("[data-type=ordered-list]").click();
  },true);
  sourceField.addEventListener("paste", event => {
    if (!current || mode !== "source" || composing || !event.clipboardData) return;
    const plain = event.clipboardData.getData("text/plain").replace(/\r\n?/g,"\n");
    const converted = recognizeTables(plain);
    if (converted === plain) return;
    const before = sourceField.value.slice(0,sourceField.selectionStart), after = sourceField.value.slice(sourceField.selectionEnd);
    if (before.slice(before.lastIndexOf("\n")+1).trim() || after.split("\n",1)[0].trim()) return;
    const line = before.split("\n").length-1;
    const inParagraph = markdownBlocks(before+plain+after).some(token =>
      token.type==="paragraph_open" && token.level===0 && token.map[0]<=line && token.map[1]>line);
    if (!inParagraph) return;
    event.preventDefault();
    if (!document.execCommand("insertText",false,converted)) {
      sourceField.setRangeText(converted,sourceField.selectionStart,sourceField.selectionEnd,"end");
      sourceField.dispatchEvent(new Event("input",{bubbles:true}));
    }
  });
  initBlockMenus(editor);
  document.addEventListener("selectionchange",followBlock);
  editor.addEventListener("click", e => { activeBlock=writingBlock(e.target); positionBlockTag(); });
  editor.addEventListener("paste", e => {
    const data=e.clipboardData, block=writingBlock(getSelection().focusNode);
    if (!data || data.files.length || block?.matches(codeBlockSelector) || /<table[\s>]/i.test(data.getData("text/html"))) return;
    const plain=data.getData("text/plain").replace(/\r\n?/g,"\n");
    const parsed=recognizeTables(plain);
    if (parsed!==plain) { e.preventDefault(); e.stopImmediatePropagation(); rich.insertMD(parsed); linkifyText(editor); readRich(); }
    else setTimeout(()=>{ if (!richHost.hidden) { linkifyText(editor); readRich(); } },0);
  },true);
  editor.addEventListener("input",e=>{
    if (e.isComposing) return;
    clearTimeout(linkTimer);
    linkTimer=setTimeout(linkifyCurrentBlock,220);
    if (e.inputType==="insertParagraph" || e.inputType==="insertLineBreak") setTimeout(recognizeEnteredRows,0);
  });
  editor.addEventListener("keyup",e=>{ if (e.key==="Enter" && !e.isComposing) recognizeEnteredRows(); });
  editor.addEventListener("compositionend",()=>{ clearTimeout(linkTimer); linkTimer=setTimeout(linkifyCurrentBlock,220); });
}
