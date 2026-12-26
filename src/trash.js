"use strict";

const trashSelection = new Set();
let trashItems = [], trashAnchor = "", trashPreviewId = "", trashPreviewRevision = 0;
let trashWorking = false;

function trashMessage(text, details = "", error = false) {
  const status = byId("trash-status");
  status.textContent = text;
  status.title = details;
  status.classList.toggle("error-text",error);
}

function updateTrashSelection() {
  const count = trashSelection.size;
  const all = byId("trash-select-all");
  all.disabled = trashWorking || !trashItems.length;
  all.checked = !!count && count === trashItems.length;
  all.indeterminate = !!count && count < trashItems.length;
  byId("trash-selection").textContent = count ? "已选 " + count : trashItems.length + " 篇笔记";
  byId("trash-restore").disabled = byId("trash-purge").disabled = trashWorking || !count;
  byId("trash-close").disabled = trashWorking;
  for (const row of byId("trash-list").querySelectorAll("[data-archive]")) {
    const selected = trashSelection.has(row.dataset.archive);
    const box = row.querySelector("input"), button = row.querySelector("button");
    box.checked = selected;
    box.disabled = button.disabled = trashWorking;
    row.classList.toggle("selected",selected);
    if (row.dataset.archive === trashPreviewId) button.setAttribute("aria-current","true");
    else button.removeAttribute("aria-current");
  }
}

function finishTrashWork() {
  trashWorking = false;
  updateTrashSelection();
  if (closeRequested && !editingLocked) unlock(false);
}

async function previewTrashNote(id) {
  if (id === trashPreviewId) return;
  trashPreviewId = id;
  const revision = ++trashPreviewRevision;
  const note = trashItems.find(item => item.id === id);
  const body = byId("trash-note-body"), details = byId("trash-details");
  body.hidden = details.hidden = !note;
  if (!note) { body.textContent = ""; return; }
  byId("trash-note-title").textContent = note.name;
  byId("trash-location").textContent = note.location;
  byId("trash-location").title = note.location;
  body.textContent = "正在读取正文…";
  body.scrollTop = 0;
  try {
    const text = await request("trashRead",{archive:id});
    if (revision === trashPreviewRevision) body.textContent = text || "这篇笔记没有正文。";
  } catch (error) {
    if (revision === trashPreviewRevision) body.textContent = error.message;
  }
}

function selectTrashNote(id, event, toggle) {
  if (trashWorking) return;
  const keep = toggle || event.ctrlKey;
  if (!keep) trashSelection.clear();
  if (event.shiftKey) {
    const end = trashItems.findIndex(item => item.id === id);
    let start = trashItems.findIndex(item => item.id === trashAnchor);
    if (start < 0) { start = end; trashAnchor = id; }
    for (let index = Math.min(start,end); index <= Math.max(start,end); index++)
      trashSelection.add(trashItems[index].id);
  } else {
    if (!keep || !trashSelection.delete(id)) trashSelection.add(id);
    trashAnchor = id;
  }
  previewTrashNote(id);
  updateTrashSelection();
}

function renderTrashList() {
  const list = byId("trash-list"), scrollTop = list.scrollTop;
  const fragment = document.createDocumentFragment();
  for (const item of trashItems) {
    const row = document.createElement("div");
    row.className = "trash-row";
    row.dataset.archive = item.id;
    const box = document.createElement("input");
    box.type = "checkbox";
    box.setAttribute("aria-label","选择 " + item.name);
    box.onclick = event => selectTrashNote(item.id,event,true);
    const button = document.createElement("button");
    button.type = "button";
    button.title = item.name;
    button.onclick = event => selectTrashNote(item.id,event,false);
    const name = document.createElement("span");
    name.className = "trash-entry-name";
    name.textContent = item.name;
    const meta = document.createElement("span");
    meta.className = "trash-entry-meta";
    const date = new Date(item.deleted).toLocaleString("zh-CN",{year:"numeric",month:"short",day:"numeric",hour:"2-digit",minute:"2-digit",hour12:false});
    meta.textContent = date + (parentFolder(item.key) ? " · " + parentFolder(item.key) : "");
    button.append(name,meta);
    row.append(box,button);
    fragment.append(row);
  }
  if (!trashItems.length) {
    const empty = document.createElement("p");
    empty.className = "list-empty";
    empty.textContent = "回收站为空。";
    fragment.append(empty);
  }
  list.replaceChildren(fragment);
  list.scrollTop = scrollTop;
  if (!trashItems.some(item => item.id === trashPreviewId)) previewTrashNote(trashItems[0]?.id || "");
  updateTrashSelection();
}

async function openTrash() {
  const dialog = byId("trash-dialog");
  if (editingLocked || dialog.open) return;
  trashItems = [];
  trashSelection.clear();
  trashAnchor = "";
  trashPreviewId = "";
  byId("trash-details").hidden = byId("trash-note-body").hidden = true;
  byId("trash-list").replaceChildren();
  trashMessage("正在读取回收站…");
  trashWorking = true;
  updateTrashSelection();
  dialog.showModal();
  try {
    const result = await request("trashList");
    trashItems = result.items;
    renderTrashList();
    trashMessage(result.unreadable ? result.unreadable + " 条删除记录无法读取。" : "", "", !!result.unreadable);
  } catch (error) { trashMessage(error.message,"",true); }
  finally {
    finishTrashWork();
    byId("trash-close").focus({preventScroll:true});
  }
}

function confirmTrashPurge(count) {
  const dialog = byId("trash-confirm-dialog");
  byId("trash-confirm-info").textContent = "将彻底删除所选的 " + count + " 篇笔记。删除后无法恢复。";
  byId("trash-confirm").textContent = "彻底删除 " + count + " 篇";
  dialog.returnValue = "cancel";
  const choice = new Promise(resolve => {
    dialog.addEventListener("close",() => resolve(dialog.returnValue === "purge"),{once:true});
  });
  dialog.showModal();
  return choice;
}

async function changeTrash(restore) {
  if (trashWorking || editingLocked) return;
  const ids = trashItems.filter(item => trashSelection.has(item.id)).map(item => item.id);
  if (!ids.length || (!restore && !await confirmTrashPurge(ids.length))) return;
  if (!byId("trash-dialog").open || trashWorking) return;
  trashWorking = true;
  updateTrashSelection();
  trashMessage(restore ? "正在恢复笔记…" : "正在彻底删除笔记…");
  try {
    const result = await request(restore ? "trashRestore" : "trashPurge",{archives:ids});
    const completed = new Set(result.completed.map(item => item.id));
    const details = result.failed.map(failure => {
      const name = trashItems.find(item => item.id === failure.id)?.name;
      return (name ? name + "　" : "") + failure.message;
    });
    for (const id of completed) trashSelection.delete(id);
    trashItems = trashItems.filter(item => !completed.has(item.id));
    renderTrashList();
    const renamed = result.completed.filter(item => item.renamed);
    let message = (restore ? "已恢复 " : "已彻底删除 ") + completed.size + " 篇笔记。";
    if (renamed.length) {
      message += renamed.length + " 篇因同名已加编号。";
      details.push(...renamed.map(item => item.renamed));
    }
    if (result.failed.length)
      message += result.failed.length + " 篇处理失败。" + result.failed[0].message;
    if (restore && completed.size) {
      try { await reloadLibrary(); renderList(); }
      catch (error) { message += "笔记列表刷新失败。"; details.push(error.message); }
    }
    trashMessage(message,details.join("\n"),result.failed.length > 0);
  } catch (error) { trashMessage(error.message,"",true); }
  finally { finishTrashWork(); }
}

function initTrash() {
  const dialog = byId("trash-dialog");
  byId("trash-open").onclick = openTrash;
  byId("trash-close").onclick = () => { if (!trashWorking) dialog.close(); };
  byId("trash-select-all").onchange = event => {
    trashSelection.clear();
    if (event.target.checked) for (const item of trashItems) trashSelection.add(item.id);
    trashAnchor = event.target.checked ? trashItems[0]?.id || "" : "";
    updateTrashSelection();
  };
  byId("trash-restore").onclick = () => changeTrash(true);
  byId("trash-purge").onclick = () => changeTrash(false);
  dialog.addEventListener("cancel",event => { if (trashWorking) event.preventDefault(); });
  dialog.addEventListener("close",() => {
    trashPreviewRevision++;
    byId("trash-open").focus({preventScroll:true});
  });
}
