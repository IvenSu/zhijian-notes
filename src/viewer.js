"use strict";

const standaloneWindow = location.hash === "#viewer";
const openingPreview = document.getElementById("opening-preview");
const largeDocument = 32768;
let sourceText = null;
let opening = standaloneWindow;

function openFile() {
  request("pickFile").catch(error => notice(error.message,true));
}

function updateWindowTitle() {
  const star = current.external && dirty() ? "* " : "";
  document.title = star + (current.title || "未命名笔记") + " · 知简笔记";
}

async function confirmFileClose(note) {
  if (!dirty(note)) return true;
  const dialog = byId("unsaved-file");
  byId("unsaved-path").textContent = note.filePath;
  dialog.returnValue = "cancel";
  const choice = new Promise(resolve => dialog.addEventListener("close",() => resolve(dialog.returnValue),{once:true}));
  dialog.showModal();
  const decision = await choice;
  if (decision === "save") await flush(true,note);
  return decision === "save" || decision === "discard";
}

function enableDocument(enabled) {
  for (const button of document.querySelectorAll("#mode-switch button,#save,#file-save-as,#contents-toggle,#find-open"))
    button.disabled = !enabled;
  richHost.inert = !enabled || richHost.hidden;
  sourceField.inert = !enabled || sourceField.hidden;
  formatBar.inert = !enabled;
}

function initViewer() {
  byId("workspace").classList.add("standalone");
  byId("toggle-side").hidden = true;
  byId("file-save-as").hidden = false;
  byId("loading").textContent = "正在读取文档…";
  enableDocument(false);
}

// Fast opens go straight to the full editor. Slow opens reuse the editor's
// parser and typography, with a read-only prefix until the real DOM is ready.
let previewTimer;
function previewDocument(file) {
  document.title = file.title + " · 知简笔记";
  documentLocation(file.folder,file.external);
  status("pending","正在读取全文…");
  const editor = getRich();
  editor.catch(() => {}); // showEditor handles fallback to source mode.
  previewTimer = setTimeout(async () => {
    try {
      const {vditor} = await editor;
      if (!opening || document.hidden) return;
      const display = prepareWriting(file.text);
      const html = display.html ?? vditor.lute.Md2VditorDOM(display.markdown);
      const prefix = documentFragment(html,location.href,display.widths,true);
      // Incomplete embedded pages and diagrams must not flash raw source.
      const embedded = prefix.querySelector('div[data-type="html-block"],code.language-html,code.language-mermaid');
      if (embedded) {
        let block = embedded;
        while (block.parentNode !== prefix) block = block.parentNode;
        while (block.nextSibling) block.nextSibling.remove();
        block.remove();
      }
      if (!prefix.firstElementChild) return;
      formatBar.hidden = false;
      openingPreview.replaceChildren(prefix);
      openingPreview.hidden = false;
    } catch { /* The complete document can still open. */ }
  },220);
}

function clearOpeningPreview() {
  opening = false;
  clearTimeout(previewTimer);
  if (openingPreview.hidden) return;
  if (current) current.view.scroll = openingPreview.scrollTop;
  openingPreview.hidden = true;
  openingPreview.replaceChildren();
}

async function openDocument(file) {
  if (file.more) {
    const chunks = [file.text];
    let chunk;
    do {
      chunk = await request("readMore");
      chunks.push(chunk.text);
    } while (chunk.more);
    file.text = chunks.join("");
  }
  await selectDocument(fromFile(file));
  enableDocument(true);
}

// The two editors share one grid cell. Keep the inactive layout only for the
// current large document so switching does not rebuild thousands of line boxes.
let sourceIdle, prepareTimer, pendingWriting;
function showSurface(active) {
  for (const field of [richHost,sourceField]) {
    field.hidden = field.inert = field !== active;
    field.classList.toggle("cached-surface",field !== active && !document.hidden && current.text.length >= largeDocument &&
      (field === richHost ? richOwner === current : sourceText !== null));
  }
}

function cancelPreparation() {
  cancelIdleCallback(sourceIdle);
  clearTimeout(prepareTimer);
  if (!pendingWriting) return;
  pendingWriting.cancelled = true;
  pendingWriting.worker?.terminate();
  pendingWriting = null;
}

function clearSourceCache() {
  sourceField.classList.remove("cached-surface");
  if (sourceText !== null) sourceField.value = "";
  sourceText = null;
}

function prepareOtherMode() {
  cancelPreparation();
  if (mode === "write" && sourceField.hidden && sourceText !== current.text) clearSourceCache();
  if (document.hidden || current.text.length < largeDocument) return;
  if (mode === "source" && richSource !== current.text) richHost.classList.remove("cached-surface");
}

// Only allocate a second layout or parser when the user approaches a mode switch.
function prepareSwitch(next) {
  if (!current || editingLocked || composing || document.hidden || mode === next ||
      current.text.length < largeDocument) return;
  if (next === "source") {
    cancelIdleCallback(sourceIdle);
    sourceIdle = requestIdleCallback(() => {
      if (!document.hidden && !editingLocked && mode === "write" && !composing && sourceField.hidden) {
        loadSource();
        sourceField.classList.add("cached-surface");
      }
    });
  } else if (rich && !pendingWriting && (richOwner !== current || richSource !== current.text)) {
    const job = pendingWriting = {text:current.text};
    job.ready = prepareWritingJob(job);
    prepareTimer = setTimeout(cancelPreparation,12000);
  }
}

document.addEventListener("visibilitychange",() => {
  if (document.hidden) {
    cancelPreparation();
    releasePositionCaches();
    for (const field of [richHost,sourceField]) {
      if (field.hidden) field.classList.remove("cached-surface");
    }
  } else if (current && rich) scheduleEditorOverlays();
});

async function prepareWritingJob(job) {
  try {
    const worker = job.worker = await createWritingWorker();
    if (job.cancelled) { worker.terminate(); return null; }
    const {preview,hint} = (await getRich()).vditor.options;
    if (job.cancelled) return null;
    const display = await convertInWorker(worker,{text:job.text,edit:{
      markdown:preview.markdown,inlineDigit:preview.math.inlineDigit,
      emoji:hint.emoji,emojiPath:hint.emojiPath
    }});
    return {worker,display:{...display,markdown:job.text}};
  } catch {
    job.worker?.terminate();
    return null;
  }
}

function takeWritingJob(text) {
  const job = pendingWriting;
  if (job?.text === text) pendingWriting = null;
  cancelPreparation();
  return job?.text === text ? job.ready : prepareWritingJob({text});
}

// The bundled parser is served by WebView2's document resource handler.
// A local blob lets worker scripts run offline without a second origin.
async function scriptBytes(path) {
  const response = await fetch(path);
  if (!response.ok) throw new Error("无法加载文档组件");
  return response.arrayBuffer();
}
async function createWritingWorker() {
  const scripts = await Promise.all(["/vditor/dist/js/lute/lute.min.js",
    "/vditor/markdown-it/markdown-it.min.js","/tables.js","/writing-worker.js"].map(scriptBytes));
  const url = URL.createObjectURL(new Blob(scripts.flatMap(bytes => [bytes,"\n;\n"]),{type:"text/javascript"}));
  try {
    const worker = new Worker(url);
    // Catch load errors even if the editor is still loading in parallel.
    try { await convertInWorker(worker,{ready:true}); }
    catch (error) { worker.terminate(); throw error; }
    return worker;
  }
  finally { URL.revokeObjectURL(url); }
}

function loadSource() {
  if (sourceText === current.text) return;
  sourceField.value = current.text;
  sourceText = current.text;
}

function convertInWorker(worker,fields) {
  return new Promise((resolve,reject) => {
    const fail = () => reject(new Error("后台文档转换失败"));
    worker.onmessage = ({data}) => data.error ? fail() : resolve(data);
    worker.onerror = fail;
    worker.onmessageerror = fail;
    worker.postMessage(fields);
  });
}

// Populate a single editing host without wrapper nodes in the Markdown.
// Native block virtualization keeps the caret, undo and clipboard continuous.
async function mountWritingPages(display,editor,body) {
  const pages = display.pages;
  // Vditor initializes formula preview nodes in setValue. Keep that path
  // when a later page contains a renderer that needs its post-processing.
  const batch = pages.length > 1 && !pages.some((html,i) =>
    i && /data-type="(?:math-inline|math-block)"|class="language-math"/.test(html));
  display.html = batch ? pages[0] : pages.join("");
  setWritingValue(display);
  clearTimeout(editor.wysiwyg.afterRenderTimeoutId);
  if (!batch) return;
  display.html = pages[0] = "";
  const template = document.createElement("template");
  let deadline = performance.now()+8;
  for (let i=1; i<pages.length; i++) {
    if (performance.now() >= deadline) {
      if (globalThis.scheduler?.yield) await globalThis.scheduler.yield();
      else await new Promise(resolve => setTimeout(resolve,0));
      deadline = performance.now()+8;
    }
    template.innerHTML = hydrateWriting(pages[i]);
    for (const image of template.content.querySelectorAll("img")) {
      image.loading = "lazy";
      image.decoding = "async";
    }
    pages[i] = "";
    body.append(template.content);
  }
}

async function loadWritingDocument(editor,text,conversion) {
  const prepared = conversion && await conversion;
  const worker = prepared?.worker;
  try {
    const display = prepared?.display ?? prepareWriting(text);
    const body = writingBody();
    body.classList.toggle("virtual-writing",text.length >= largeDocument);
    if (display.pages) await mountWritingPages(display,editor,body);
    else {
      setWritingValue(display);
      clearTimeout(editor.wysiwyg.afterRenderTimeoutId);
    }
    display.html = display.pages = null;
    if (/(?:https?:\/\/|www\.)/i.test(text)) linkifyText(body,false);
    // Commit the handoff in one task. Do not reset the scroll position
    // again after the asynchronous baseline serialization finishes.
    clearOpeningPreview();
    showSurface(richHost);
    resetTables(display.widths);
    body.scrollTop = current.view.scroll;
    if (prepared) prepared.display = null;
    if (worker) {
      byId("loading").textContent = "正在准备编辑…";
      const html = body.innerHTML;
      try {
        const result = await convertInWorker(worker,{snapshot:encodeFontRuns(html)});
        return withTableWidths(normalizeWritingMarkdown(html,result.markdown));
      } catch { /* Fall back to the editor's own serializer. */ }
    }
    return withTableWidths(rich.getValue());
  } finally { worker?.terminate(); }
}
