"use strict";

const byId = id => document.getElementById(id);
const sourceField = byId("source");
const richHost = byId("rich");
const formatBar = byId("format-bar");
const bridge = window.chrome.webview;
const requests = new Map();
let serial = 0;
let notes = [];
let current;
let mode = "write", rich, richAssets, richReady, richOwner, richBaseline = "", richSource = "";
let editingLocked = true, closeRequested = false, composing = false, saveTimer, noticeTimer;
let writes = Promise.resolve(), imageWork = Promise.resolve();
let setWritingValue, richNeedsSync = false;
const documentFind = createDocumentFind();
// A preview, drag handle or selection highlight is not an edit. Keep the
// synchronous flush for real changes that arrive before Vditor's debounce.
function changedWriting(records) {
  return records.some(record => {
    const target = record.target;
    const element = target.nodeType === Node.ELEMENT_NODE ? target : target.parentElement;
    if (element?.closest(".diagram-preview,.vditor-wysiwyg__preview")) return false;
    if (record.type === "attributes") {
      if (target === writingBody() || record.attributeName === "data-table-view") return false;
      if (record.attributeName === "class" && target.matches("div[data-block],table[data-block],ol,ul")) return false;
      if (record.attributeName === "style" && target.matches("pre,div[data-block]")) return false;
    }
    if (record.type !== "childList") return true;
    const content = node => !node.matches?.(".diagram-preview,.vditor-wysiwyg__preview,wbr");
    return Array.prototype.some.call(record.addedNodes,content) ||
      Array.prototype.some.call(record.removedNodes,content);
  });
}
const writingChanges = new MutationObserver(records => {
  if (!current || richOwner !== current) return;
  if (changedWriting(records)) {
    richNeedsSync = true;
    writingIndex = null;
  }
});
function markWritingSynced() {
  writingChanges.takeRecords();
  richNeedsSync = false;
}

function request(action, fields = {}) {
  return new Promise((resolve, reject) => {
    const id = ++serial;
    requests.set(id, {resolve, reject});
    bridge.postMessage({id, action, ...fields});
  });
}

bridge.addEventListener("message", event => {
  const message = event.data;
  if (message.event === "preview" && standaloneWindow && !current) { previewDocument(message); return; }
  if (message.event === "close") { closeWindow(); return; }
  if (message.event === "libraryChanged") { scheduleLibraryRefresh(); return; }
  const pending = requests.get(message.id);
  if (!pending) return;
  requests.delete(message.id);
  if (message.ok) pending.resolve(message.data);
  else pending.reject(new Error(message.error || "操作未完成，请重试。"));
});

function notice(text, permanent = false) {
  clearTimeout(noticeTimer);
  byId("notice-text").textContent = text;
  byId("notification").hidden = false;
  if (!permanent) noticeTimer = setTimeout(() => { byId("notification").hidden = true; }, 5500);
}
byId("dismiss").onclick = () => { byId("notification").hidden = true; };

function status(state, label) {
  byId("save-state").dataset.state = state;
  byId("state-text").textContent = label;
}

function draft() {
  return fromFile({info:{key:null,folder:selectedFolder,title:""},text:"",version:null,encoding:"UTF-8"});
}
function fromFile(file) {
  return {...file.info, version: file.version, encoding: file.encoding, text: file.text,
    external:file.external, filePath:file.filePath, savedText:file.text, savedTitle:file.info.title,
    view:{mode:"write",caret:0,scroll:0}};
}
const noteTime = new Intl.DateTimeFormat("zh-CN", {hour:"2-digit", minute:"2-digit", hour12:false});
const noteDate = new Intl.DateTimeFormat("zh-CN", {month:"short", day:"numeric"});
function dateLabel(stamp) {
  const date = new Date(stamp);
  return (date.toDateString() === new Date().toDateString() ? noteTime : noteDate).format(date);
}
function icon(name) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  const use = document.createElementNS(ns, "use");
  svg.classList.add("icon");
  svg.setAttribute("aria-hidden", "true");
  use.setAttribute("href", "#i-" + name);
  svg.append(use);
  return svg;
}
function noteMetadata(item, search) {
  return "Markdown  ·  " + (search && item.folder ? item.folder : item.key ? dateLabel(item.modified) : "草稿");
}

function renderList(anchor = null) {
  const list = byId("note-list"), scrollTop = list.scrollTop;
  const search = byId("search").value.trim().toLocaleLowerCase();
  const all = current && !current.external && !current.key ? [current, ...notes] : notes;
  const filtered = search ? all.filter(n => (n.title || "未命名笔记").toLocaleLowerCase().includes(search)) : all;
  byId("note-count").dataset.total = search ? filtered.length + " / " + all.length : String(all.length);
  function noteRow(item) {
    const selected = current && !current.external && current.key === item.key;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "note-item" + (selected ? " current" : "");
    if (selected) button.setAttribute("aria-current", "page");
    if (item.key) button.setAttribute("aria-pressed","false");
    const copy = document.createElement("span");
    copy.className = "note-copy";
    const name = document.createElement("span");
    name.className = "note-name";
    name.textContent = item.title || "未命名笔记";
    const meta = document.createElement("span");
    meta.className = "note-meta";
    meta.textContent = noteMetadata(item,search);
    copy.append(name, meta);
    button.append(icon("note"), copy);
    button.onclick = event => {
      if (event.ctrlKey || event.shiftKey) { selectNoteWithModifier(item.key,event); return; }
      if (editingLocked) return;
      if (!current?.external && current?.key === item.key) { selectOnlyNote(item.key); updateNoteSelection(); focusBody(); return; }
      if (!item.key) { focusBody(); return; }
      const position = captureLibraryAnchor(row);
      transition(async () => { await selectDocument(fromFile(await request("open", {key:item.key})),position); });
    };
    const row = document.createElement("div");
    row.className = "library-note";
    row.append(button);
    addLibraryMenu(row, "note", item.key);
    setLibraryDrag(row, "note", item.key);
    return row;
  }
  const fragment = buildLibraryTree(filtered, noteRow, !!search);
  if (!fragment.childElementCount) {
    const empty = document.createElement("p");
    empty.className = "list-empty";
    empty.textContent = search ? "没有匹配的笔记" : "还没有笔记";
    fragment.append(empty);
  }
  hideNoteTooltip();
  list.replaceChildren(fragment);
  list.scrollTop = scrollTop;
  if (anchor) {
    const row = libraryRow(anchor.kind,anchor.key);
    if (row && !row.closest("[hidden]"))
      list.scrollTop += row.getBoundingClientRect().top - list.getBoundingClientRect().top - anchor.offset;
  }
  updateNoteSelection();
}

function updateBreadcrumbs() {
  const list = byId("document-path"), trail = document.createDocumentFragment();
  function add(label, path, action) {
    const item = document.createElement("li");
    const crumb = document.createElement(action ? "button" : "span");
    crumb.textContent = label;
    crumb.title = path || label;
    if (action) { crumb.type = "button"; crumb.onclick = action; }
    else { crumb.id = "document-crumb"; crumb.setAttribute("aria-current","page"); }
    item.append(crumb); trail.append(item);
  }
  if (current.external) {
    const {external,filePath} = current;
    const parts = filePath.split(/[\\/]/).filter(Boolean);
    if (filePath.startsWith("\\\\")) parts.splice(0,2,"\\\\" + parts.slice(0,2).join("\\"));
    else if (parts[0]?.endsWith(":")) parts[0] += "\\";
    const name = parts.pop();
    let directory = "";
    parts.forEach((part,index) => {
      directory += (directory && !directory.endsWith("\\") ? "\\" : "") + part;
      const up = parts.length - index - 1;
      add(part,directory,() => request("folder",{external,up}).catch(error => notice(error.message,true)));
    });
    add(name,filePath);
  } else {
    add(libraryName,libraryPath,() => revealLibraryFolder(""));
    const root = libraryPath.replace(/[\\/]$/,"");
    let folder = "";
    for (const part of current.folder.split("/").filter(Boolean)) {
      folder += (folder ? "/" : "") + part;
      const key = folder;
      add(part,root + "\\" + key.replaceAll("/","\\"),() => revealLibraryFolder(key));
    }
    const name = current.title.trim() || "未命名笔记";
    const relative = current.key || (folder ? folder + "/" : "") + name;
    add(name,root + "\\" + relative.replaceAll("/","\\"));
  }
  list.replaceChildren(trail);
  list.scrollLeft = list.scrollWidth;
}

function updateHeader() {
  updateWindowTitle();
  const standalone = !!current.external;
  byId("workspace").classList.toggle("standalone",standalone);
  byId("toggle-side").hidden = standalone;
  byId("file-save-as").hidden = !standalone;
  updateBreadcrumbs();
  byId("save").title = standalone ? "保存原文件 (Ctrl+S)" : "保存笔记 (Ctrl+S)";
  updateModeButtons();
  byId("encoding").textContent = current.encoding;
}
function updateModeButtons() {
  byId("write-mode").setAttribute("aria-pressed", String(mode === "write"));
  byId("source-mode").setAttribute("aria-pressed", String(mode === "source"));
}
let countTimer;
function count(defer = false) {
  clearTimeout(countTimer);
  if (defer && current.text.length > largeDocument) {
    countTimer = setTimeout(count, 180);
    return;
  }
  const view = current.view;
  if (view.countText !== current.text) {
    const length = current.text.replace(/\s+|[\uD800-\uDBFF](?=[\uDC00-\uDFFF])/g, "").length;
    setCharacterCount(length);
    return;
  }
  byId("characters").textContent = view.countLabel;
}

function setCharacterCount(length) {
  const view = current.view;
  view.countText = current.text;
  view.countLabel = length.toLocaleString("zh-CN") + " 字符";
  byId("characters").textContent = view.countLabel;
  byId("characters").title = "正文中除空白以外的字符数，含 Markdown 标记";
}
function dirty(note = current) {
  return !!note && (note.text !== note.savedText || note.title !== note.savedTitle);
}
function changed() {
  if (!current) return;
  count(true);
  if (current.external) updateWindowTitle();
  clearTimeout(saveTimer);
  if (!dirty()) { status(current.key ? "saved" : "", current.key ? "已保存" : "新草稿"); return; }
  status("pending", current.external ? "未保存" : "等待保存");
  if (!current.external && !composing) saveTimer = setTimeout(() => flush().catch(() => {}), 650);
}

// Retain the exact source when opening, browsing or switching modes without an edit.
function readRich(markdown) {
  if (!current || mode !== "write" || richOwner !== current || composing) return;
  // Vditor already serialized the current DOM for its input callback.
  const rendered = withTableWidths(markdown ?? rich.getValue());
  markWritingSynced();
  writingIndex = null;
  if (rendered === richBaseline) return;
  resetPositions();
  richBaseline = rendered;
  richSource = rendered;
  current.text = rendered;
  prepareOtherMode();
  scheduleOutline();
  changed();
}

function syncPendingWriting() {
  if (mode === "write" && (richNeedsSync || changedWriting(writingChanges.takeRecords()))) readRich();
}

function flush(explicit = false, target = current) {
  if (target === current) clearTimeout(saveTimer);
  const write = async () => {
    if (!target) return;
    if (target === current) {
      if (composing) return;
      // Include pending DOM edits even when switching modes before the input debounce.
      syncPendingWriting();
      clearTimeout(saveTimer);
    }
    if (target.external && !explicit) return;
    if (!dirty(target) && !(explicit && !target.key)) return;
    const snapshot = {key: target.key, folder: target.folder, version: target.version, title: target.title,
      text: target.text, external:target.external};
    if (current === target) status("pending", "正在保存");
    try {
      const file = await request(target.external ? "saveFile" : "save", snapshot);
      target.key = file.info.key;
      target.folder = file.info.folder;
      target.version = file.version;
      target.encoding = file.encoding;
      target.modified = file.info.modified;
      target.created = file.info.created;
      target.savedTitle = file.info.title;
      target.savedText = snapshot.text;
      if (target.title === snapshot.title) target.title = file.info.title;
      if (target.external) {
        if (current === target) {
          updateHeader();
          if (dirty()) changed(); else status("saved","已保存");
        }
        return;
      }
      if (snapshot.key) remapNoteSelection(snapshot.key,target.key);
      else if (target === current && !selectedNoteKeys.size) selectOnlyNote(target.key);
      const at = notes.findIndex(note => note.key === target.key);
      if (file.notice || snapshot.key !== target.key || at < 0 || librarySorts[target.folder]?.by === "modified") {
        await reloadLibrary();
        renderList();
        remember(target.key);
        updateHeader();
        if (file.notice) notice(file.notice, true);
      } else {
        notes[at] = file.info;
        const meta = libraryRow("note",target.key)?.querySelector(".note-meta");
        if (meta) meta.textContent = noteMetadata(file.info,byId("search").value.trim());
      }
      if (dirty()) changed(); else status("saved", "已保存");
    } catch (error) {
      if (current === target) status("error", "保存失败");
      notice((target.external ? "可另存当前编辑。" : "笔记仍在编辑区。") + "保存失败：" + error.message, true);
      throw error;
    }
  };
  writes = writes.catch(() => {}).then(write);
  return writes;
}

function remember(key) {
  try { localStorage.setItem(lastNoteStorageKey(), key); } catch (_) { /* File storage remains available. */ }
}

async function settleInput() {
  if (composing && document.activeElement instanceof HTMLElement) {
    document.activeElement.blur();
    await new Promise(resolve => setTimeout(resolve, 0));
  }
  if (composing) throw new Error("请先确认输入法中的文字。");
  await imageWork;
}

function lockPaper(locked) {
  document.querySelector(".paper").inert = locked;
  byId("find-bar").inert = locked;
  formatBar.inert = locked;
  byId("table-layer").inert = locked;
  byId("code-layer").inert = locked;
  byId("block-tag").inert = locked;
  if (locked) { closeBlockMenu(); closeLanguages(); closeFontSizes(); }
}

async function transition(action, focus = true, beforeLock = null) {
  if (editingLocked) return;
  editingLocked = true;
  byId("new-menu").hidden = true;
  byId("new-menu-button").setAttribute("aria-expanded", "false");
  try {
    await settleInput();
    beforeLock?.();
    lockPaper(true);
    await flush();
    await action();
  } catch (error) { notice(error.message, true); }
  finally {
    lockPaper(false);
    unlock(focus);
  }
}

async function closeWindow() {
  if (standaloneWindow && !current) return request("closed",{ok:true});
  if (editingLocked || trashWorking) { closeRequested = true; return; }
  editingLocked = true;
  try {
    await settleInput();
    lockPaper(true);
    await flush();
    if (!current?.external || await confirmFileClose(current)) {
      await request("closed", {ok: true});
      return;
    }
  } catch (error) {
    notice(error.message, true);
  }
  lockPaper(false);
  await request("closed", {ok:false});
  unlock(true);
}

function unlock(focus) {
  editingLocked = false;
  if (closeRequested) { closeRequested = false; closeWindow(); }
  else if (focus) focusBody();
}

function loadElement(element) {
  return new Promise((resolve, reject) => {
    element.onload = resolve;
    element.onerror = () => reject(new Error("无法读取离线编辑器资源。"));
    document.head.append(element);
  });
}

async function attachImages(fileList) {
  const owner = current;
  for (const file of fileList) {
    if (file.type !== "image/png" && file.type !== "image/jpeg") throw new Error("可插入 PNG 或 JPEG 图片。");
    const data = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result.split(",")[1]);
      reader.onerror = () => reject(new Error("读取图片失败。"));
      reader.readAsDataURL(file);
    });
    if (current !== owner || richOwner !== owner) return;
    const stored = await request("image", {mime: file.type, text: data, external:owner.external});
    const path = owner.external ? stored : "../".repeat(owner.folder ? owner.folder.split("/").length : 0) + stored;
    if (current === owner && richOwner === owner) {
      rich.insertMD("![图片](" + path + ")");
      readRich();
    }
  }
}

function loadRichAssets() {
  if (!richAssets) {
    const style = document.createElement("link");
    style.rel = "stylesheet"; style.href = "/vditor/dist/index.css";
    const script = document.createElement("script");
    script.src = "/vditor/dist/index.min.js";
    // Vditor recognizes this ID and reuses the already loaded offline SVG symbols.
    const glyphs = document.createElement("script");
    glyphs.id = "vditorIconScript";
    glyphs.src = "/vditor/dist/js/icons/ant.js";
    richAssets = Promise.all([getSourceParser(),loadElement(style),loadElement(script),loadElement(glyphs)]).then(([parser]) => {
      writingParser = parser;
    });
  }
  return richAssets;
}

function getRich() {
  if (richReady) return richReady;
  richReady = (async () => {
    await loadRichAssets();
    // A large file can finish streaming while Vditor is still loading.
    // Publish the instance only after its editing surface is ready.
    let instance;
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error("即时排版启动超时。")), 20000);
      instance = new Vditor(richHost, {
        mode: "wysiwyg", lang: "zh_CN", cdn: location.origin + "/vditor",
        cache: {enable: false}, width: "100%", height: "100%", undoDelay: 180,
        placeholder: "从这里开始写…", value: "", icon: "ant",
        toolbar: [{name:"paragraph",tip:"段落",icon:"<svg></svg>",click:useParagraph}, "headings", "bold", "italic",
          {name:"font-size",tip:"字号",icon:"<svg></svg>",click:openFontSizes}, "|", "list", {name:"ordered-list", hotkey:"⇧⌘7"}, "check", "quote",
          {name:"divider",tip:"分割线",icon:"<svg></svg>",click:insertDivider}, "link", "table", "code",
          {name:"formula",tip:"公式块",icon:"<svg></svg>",click:openFormula}, "|", "undo", "redo"],
        toolbarConfig: {pin: false}, outline: {enable: false},
        customWysiwygToolbar: filterTablePopover,
        preview: {markdown: {sanitize:true, autoSpace:false, gfmAutoLink:true, codeBlockPreview:false, inlineMath:true, mathBlockPreview:true},
          math:{engine:"KaTeX",inlineDigit:true}, hljs:{style:"github"}, render:{media:{enable:false}}},
        link: {isOpen: false, click: openWritingLink}, hint: {emojiPath: location.origin + "/vditor/dist/images/emoji"},
        upload: {accept: "image/png,image/jpeg", handler: files => {
          imageWork = imageWork.then(() => attachImages(Array.from(files))).catch(error => notice(error.message, true));
          return null;
        }},
        after: () => { clearTimeout(timeout); resolve(); },
        input: markdown => {
          readRich(markdown);
          if (current && mode === "write" && richOwner === current) current.view.checkpoint = current.text;
        }
      });
    });
    if (!instance.vditor?.wysiwyg?.element) throw new Error("写作编辑器未能完成初始化。");
    rich = instance;
    installWritingHistory(rich.vditor);
    setWritingValue = installWritingFormats(rich.vditor.lute);
    const toolbar = rich.vditor.toolbar.element;
    const captions = {paragraph:"段落", "font-size":"字号", divider:"分割线", formula:"公式块"};
    for (const button of toolbar.querySelectorAll(".vditor-toolbar__item > button")) {
      const glyph = button.querySelector("svg");
      const use = document.createElementNS("http://www.w3.org/2000/svg", "use");
      use.setAttribute("href", "#f-" + button.dataset.type);
      use.setAttribute("width", "24");
      use.setAttribute("height", "24");
      glyph.setAttribute("viewBox", "2 2 20 20");
      glyph.setAttribute("aria-hidden","true");
      glyph.replaceChildren(use);
      const caption = document.createElement("span");
      caption.className = "tool-caption";
      caption.setAttribute("aria-hidden", "true");
      caption.textContent = captions[button.dataset.type] ?? window.VditorI18n[button.dataset.type];
      button.append(caption);
    }
    formatBar.append(toolbar);
    initWriting(writingBody());
    writingChanges.observe(writingBody(),{subtree:true,childList:true,characterData:true,attributes:true});
    writingBody().addEventListener("scroll", scheduleScrollHighlight, {passive: true});
    return rich;
  })();
  return richReady;
}

function focusBody() {
  if (!current || editingLocked) return;
  if (!sourceField.hidden) sourceField.focus({preventScroll: true});
  else if (rich && !richHost.hidden) writingBody().focus({preventScroll:true});
}

async function showEditor(switching = false) {
  const useRich = mode === "write";
  const view = current.view;
  const reuse = useRich && richOwner === current && richSource === current.text;
  setSelectedTable(null);
  if (switching) updateModeButtons(); else updateHeader();
  formatBar.hidden = !useRich || !formatBar.firstElementChild;
  if (useRich) {
    byId("loading").textContent = "正在打开编辑器…";
    const refresh = !reuse;
    const conversion = refresh && current.text.length >= largeDocument
      ? takeWritingJob(current.text) : null;
    if (reuse) showSurface(richHost);
    else if (conversion && !switching && richOwner !== current) showSurface(null);
    byId("loading").hidden = reuse;
    try {
      await getRich();
      formatBar.hidden = false;
      if (refresh) {
        writingIndex = null;
        richOwner = null;
        const editor = rich.vditor;
        richBaseline = await loadWritingDocument(editor,current.text,conversion);
        richSource = current.text;
        if (view.history && view.historyText === current.text) {
          editor.undo.wysiwyg = view.history;
          editor.undo.resetIcon(editor);
        } else {
          rich.clearStack();
          view.history = null;
          view.historyText = null;
        }
        richOwner = current;
        view.checkpoint = current.text;
        markWritingSynced();
      }
      if (!switching) {
        if (view.caret) setWritingSelection({start:view.caret,end:view.caret});
        if (reuse) writingBody().scrollTop = view.scroll;
      }
    } catch (error) {
      conversion?.then(job => job?.worker.terminate());
      mode = "source";
      notice(error.message + " 已打开 Markdown 源码。", true);
      return showEditor();
    }
  } else {
    clearOpeningPreview();
    loadSource();
    showSurface(sourceField);
    if (!switching) {
      sourceField.setSelectionRange(view.caret,view.caret);
      sourceField.scrollTop = view.scroll;
    }
  }
  byId("loading").hidden = true;
  documentFind.refresh();
  prepareOtherMode();
  scheduleOutline(0);
  scheduleEditorOverlays();
}

function documentPath(folder, external) {
  const path = folder ? folder.split("/").map(encodeURIComponent).join("/") + "/" : "";
  const prefix = external ? "/external/" + external + "/" : folder ? "/library/" : "/";
  return prefix + path + "index.html";
}

function documentLocation(folder, external) {
  const locationPath = documentPath(folder,external);
  if (location.pathname !== locationPath) history.replaceState(null, "", locationPath);
}

async function selectDocument(next, anchor = null) {
  if (current === next) return;
  documentFind.close(false);
  const reuseList = anchor?.kind === "note" && !current?.external && current?.key &&
    selectedFolder === next.folder && (!next.folder || openFolders.has(next.folder)) &&
    libraryRow("note",next.key);
  // The outgoing note has already been flushed and will not be reused.
  if (current && richOwner === current) clearTimeout(rich.vditor.wysiwyg.afterRenderTimeoutId);
  activeBlock = null;
  closeBlockMenu();
  cancelPreparation();
  resetPositions();
  clearSourceCache();
  current = next;
  selectOnlyNote(next.external ? null : next.key);
  if (!next.external) {
    selectLibraryFolder(next.folder || "");
  }
  documentLocation(next.folder,next.external);
  mode = next.view.mode;
  resetOutline();
  if (next.key && !next.external) remember(next.key);
  if (next.text.length > largeDocument) byId("characters").textContent = "统计中…";
  count(true);
  if (reuseList) {
    const previous = byId("note-list").querySelector(".note-item.current");
    previous?.classList.remove("current");
    previous?.removeAttribute("aria-current");
    const button = reuseList.querySelector(".note-item");
    button.classList.add("current");
    button.setAttribute("aria-current","page");
    updateNoteSelection();
  } else if (!next.external) renderList(anchor);
  if (dirty(next)) status("pending",next.external ? "未保存" : "等待保存");
  else if (next.external) status("pending","正在排版全文…");
  else status(next.key ? "saved" : "", next.key ? "已保存" : "新草稿");
  await showEditor();
  if (next.external && !dirty(next)) status("saved","已保存");
}

function rememberEditorView(position) {
  if (!current) return;
  const view = current.view;
  view.mode = mode;
  if (mode === "source") {
    view.caret = sourceField.selectionStart;
    view.scroll = sourceField.scrollTop;
  } else if (rich && richOwner === current && !richHost.hidden) {
    view.caret = position?.start ?? capturePosition().start;
    view.scroll = writingBody().scrollTop;
    const editor = rich.vditor;
    clearTimeout(editor.wysiwyg.afterRenderTimeoutId);
    if (view.checkpoint !== current.text) editor.undo.addToUndoStack(editor);
    view.history = editor.undo.wysiwyg;
    view.historyText = view.checkpoint = current.text;
  }
}

async function switchMode(next) {
  if (!current || editingLocked || mode === next) return;
  let position;
  await transition(async () => {
    rememberEditorView(position);
    mode = current.view.mode = next;
    await showEditor(true);
  },false,() => {
    syncPendingWriting();
    position = captureSwitch();
  });
  if (editingLocked) return;
  focusBody();
  if (position && mode === next) restoreSwitch(position);
}

function create() {
  return transition(async () => {
    byId("search").value = "";
    await selectDocument(draft());
  });
}

function focusSearch() {
  if (byId("workspace").classList.contains("folded")) byId("toggle-side").click();
  byId("search").focus();
  byId("search").select();
}
function importFile() {
  return transition(async () => {
    const imported = await request("import", {folder: selectedFolder});
    if (!imported) return;
    byId("search").value = "";
    await reloadLibrary();
    await selectDocument(fromFile(imported));
  });
}
function toggleNewMenu(show) {
  byId("new-menu").hidden = !show;
  byId("new-menu-button").setAttribute("aria-expanded", String(show));
  if (show) byId("new-md").focus();
}

byId("new-note").onclick = create;
byId("new-md").onclick = create;
byId("new-menu-button").onclick = () => toggleNewMenu(byId("new-menu").hidden);
byId("mode-switch").addEventListener("mousedown",event => {
  // Preserve the selection until its endpoints have been mapped.
  if (event.button === 0) event.preventDefault();
});
byId("write-mode").onclick = () => switchMode("write");
byId("source-mode").onclick = () => switchMode("source");
for (const next of ["write","source"])
  byId(next+"-mode").addEventListener("pointerenter",() => prepareSwitch(next));
byId("import").onclick = importFile;
byId("open-file").onclick = openFile;
byId("file-save-as").onclick = () => saveNoteAs(current.key);
byId("save").onclick = () => {
  if (editingLocked) return;
  const target = current;
  settleInput().then(() => flush(true,target)).catch(() => {});
};
byId("search").oninput = () => renderList();
byId("toggle-side").onclick = () => {
  const folded = byId("workspace").classList.toggle("folded");
  const label = folded ? "展开侧栏" : "收起侧栏";
  byId("toggle-side").title = label;
  byId("toggle-side").setAttribute("aria-label", label);
  byId("toggle-side").setAttribute("aria-expanded", String(!folded));
  window.dispatchEvent(new Event("resize"));
  scheduleOutline(0);
};
formatBar.addEventListener("mousedown", e => {
  if (e.button === 0 && e.target.closest("button")) e.preventDefault();
});
initOutline();
if (standaloneWindow) initViewer();
else {
  initFolders();
  initSettings();
  initTrash();
  initNoteTooltip();
  initSidebarResize();
}
sourceField.oninput = () => {
  if (!current) return;
  resetPositions();
  current.text = sourceText = sourceField.value;
  prepareOtherMode();
  scheduleOutline();
  changed();
};
richHost.addEventListener("click", event => {
  if (event.target.matches?.('input[type="checkbox"]')) setTimeout(readRich, 0);
});
document.addEventListener("compositionstart", event => {
  if (event.target.closest("#find-bar")) return;
  composing = true;
  clearTimeout(saveTimer);
}, true);
document.addEventListener("compositionend", event => {
  if (event.target.closest("#find-bar")) return;
  composing = false;
  setTimeout(() => { readRich(); if (dirty()) changed(); }, 0);
}, true);
document.addEventListener("pointerdown", e => {
  if (!e.target.closest(".create-wrap")) toggleNewMenu(false);
});
document.addEventListener("keydown", e => {
  if (e.isComposing || composing) return;
  if (documentFind.handleKey(e)) { e.preventDefault(); e.stopImmediatePropagation(); return; }
  if (e.key === "Escape" && !byId("new-menu").hidden) {
    toggleNewMenu(false); byId("new-menu-button").focus(); return;
  }
  if (!e.ctrlKey || e.altKey || document.querySelector("dialog[open]")) return;
  const key = e.key.toLowerCase();
  if (e.shiftKey && key === "s" && current) {
    e.preventDefault(); e.stopImmediatePropagation(); saveNoteAs(current.key); return;
  }
  const handle = {
    n: standaloneWindow ? undefined : create, o: openFile,
    s: () => byId("save").click(),
    w: standaloneWindow ? () => request("closeWindow") : undefined,
    p: standaloneWindow ? undefined : focusSearch,
    f: documentFind.open,
    h: () => documentFind.open(true),
    "/": () => switchMode(mode === "source" ? "write" : "source")
  }[key];
  if (handle && !e.shiftKey) { e.preventDefault(); e.stopImmediatePropagation(); handle(); }
}, true);

(async () => {
  try {
    const initialRequest = request("init");
    loadRichAssets().catch(() => {});
    const initial = await initialRequest;
    if (initial.file) await openDocument(initial.file);
    else await activateLibrary(initial.library);
    if (initial.warning) notice(initial.warning, true);
  } catch (error) {
    if (standaloneWindow) {
      byId("loading").hidden = false;
      clearOpeningPreview();
      byId("loading").textContent = "无法打开文档。" + error.message;
    }
    notice(error.message,true);
    status("error","打开失败");
  }
  finally { unlock(true); }
})();
