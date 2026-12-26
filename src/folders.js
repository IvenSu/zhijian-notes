"use strict";

let libraryFolders = [], libraryChildren = {}, librarySorts = {}, selectedFolder = "", libraryPath = "", libraryName = "笔记库";
let libraryIsDefault = false;
let draggedItem, dropMark, libraryRefreshTimer, libraryRevision = 0;
const openFolders = new Set();
const parentFolder = key => key.slice(0, Math.max(0, key.lastIndexOf("/")));
const leafName = key => key.slice(key.lastIndexOf("/") + 1);
const inFolder = (key, folder) => key === folder || key.startsWith(folder + "/");
const lastNoteStorageKey = () => "zhijian-notes.last:" + (libraryIsDefault ? "default" : libraryPath.toLowerCase());

function useLibraryIndex(index) {
  notes = index.notes;
  libraryFolders = index.folders;
  libraryChildren = index.children;
  librarySorts = index.sorts || {};
  if (selectedFolder && !libraryFolders.includes(selectedFolder)) selectedFolder = "";
}

function applyLibraryState(state) {
  ++libraryRevision;
  selectedFolder = "";
  openFolders.clear();
  byId("search").value = "";
  libraryPath = state.path;
  libraryIsDefault = state.isDefault;
  useLibraryIndex(state);
  libraryName = state.isDefault ? "笔记库" : state.path.split(/[\\/]/).filter(Boolean).pop() || state.path;
  byId("library-path").textContent = state.path;
}

async function activateLibrary(state) {
  applyLibraryState(state);
  let file;
  if (notes.length) {
    let last;
    try {
      last = localStorage.getItem(lastNoteStorageKey()) ||
        localStorage.getItem("jianjian.last:" + (libraryIsDefault ? "default" : libraryPath.toLowerCase()));
      if (!last && libraryIsDefault) {
        const previousPath = libraryPath.replace(/[\\/][^\\/]+[\\/]notes$/i,"\\笔记");
        last = localStorage.getItem("jianjian.last:" + libraryPath.toLowerCase()) ||
          localStorage.getItem("jianjian.last:" + previousPath.toLowerCase()) ||
          localStorage.getItem("jianjian.last");
      }
    } catch (_) {}
    const item = notes.find(note => note.key === last) || notes[0];
    try { file = await request("open", {key:item.key}); }
    catch (error) { notice(error.message, true); }
  }
  await selectDocument(file ? fromFile(file) : draft());
}

function importFolder() {
  return transition(async () => {
    const result = await request("importFolder", {folder:selectedFolder});
    if (!result) return;
    await reloadLibrary();
    byId("search").value = "";
    const first = notes.find(note => inFolder(note.key, result.folder));
    if (first) await selectDocument(fromFile(await request("open", {key:first.key})));
    else { selectLibraryFolder(result.folder); useForNewNotes(result.folder); renderList(); }
    notice("已导入「" + leafName(result.folder) + "」，共 " + result.notes + " 篇 Markdown 笔记。");
  });
}

async function reloadLibrary() {
  const revision = ++libraryRevision;
  const index = await request("library");
  if (revision !== libraryRevision) return false;
  useLibraryIndex(index);
  return true;
}

// The filesystem watcher also fires for our own atomic saves. Compare the
// displayed data and the ordered children before replacing live sidebar rows.
function sameLibraryRows(previousNotes, previousChildren) {
  if (notes.length !== previousNotes.length ||
      Object.keys(previousChildren).length !== Object.keys(libraryChildren).length) return false;
  return notes.every((note,i) => note.key === previousNotes[i].key && note.modified === previousNotes[i].modified) &&
    Object.keys(previousChildren).every(folder => {
      const a = previousChildren[folder], b = libraryChildren[folder];
      return a.length === b?.length && a.every((entry,i) => entry.key === b[i].key && entry.kind === b[i].kind);
    });
}

function expandFolderPath(key, exclusive = false) {
  if (exclusive) {
    for (const open of openFolders)
      if (!inFolder(key,open) && !inFolder(open,key)) openFolders.delete(open);
  }
  for (let p = key; p; p = parentFolder(p)) openFolders.add(p);
}

function collapseFolderBranch(key) {
  for (const open of openFolders) if (!key || inFolder(open,key)) openFolders.delete(open);
}

function selectLibraryFolder(key) {
  selectedFolder = key;
  if (key) expandFolderPath(key,!openFolders.has(key));
}
function useForNewNotes(key) {
  selectedFolder = key;
  if (current && !current.key && !current.text && !current.title && current.folder !== key) {
    current.folder = key;
    updateBreadcrumbs();
  }
}

function revealLibraryFolder(key) {
  if (editingLocked) return;
  if (byId("workspace").classList.contains("folded")) byId("toggle-side").click();
  byId("search").value = "";
  selectLibraryFolder(key);
  useForNewNotes(key);
  renderList();
  const list = byId("note-list");
  if (!key) list.scrollTop = 0;
  const row = key ? list.querySelector('.folder-button[aria-current="true"]') : byId("library-root");
  row?.scrollIntoView({block:"nearest"});
  row?.focus({preventScroll:true});
}

function buildLibraryTree(items, noteRow, searching) {
  const fragment = document.createDocumentFragment();
  byId("new-note").title = "在「" + (selectedFolder || "我的笔记") + "」新建 Markdown 笔记 (Ctrl+N)";
  if (searching) {
    for (const item of items) fragment.append(noteRow(item));
    return fragment;
  }
  const noteItems = new Map(items.filter(item => item.key).map(item => [item.key,item]));
  const draft = items.find(item => !item.key);
  function appendFolder(parent, key) {
    const row = document.createElement("div");
    row.className = "folder-row";
    const button = document.createElement("button");
    button.className = "folder-button";
    button.dataset.folder = key;
    button.title = key;
    const expanded = openFolders.has(key);
    button.setAttribute("aria-expanded", String(expanded));
    if (selectedFolder === key) button.setAttribute("aria-current", "true");
    const label = document.createElement("span");
    label.textContent = leafName(key);
    button.append(icon("chevron"), icon("folder"), label);
    const children = document.createElement("div");
    children.className = "folder-children";
    children.hidden = !expanded;
    button.onclick = () => {
      if (editingLocked) return;
      const anchor = captureLibraryAnchor(row);
      if (expanded) collapseFolderBranch(key); else expandFolderPath(key,true);
      useForNewNotes(key);
      renderList(anchor);
    };
    row.append(button);
    addLibraryMenu(row, "folder", key);
    setLibraryDrag(row, "folder", key);
    parent.append(row,children);
    if (expanded) appendGroup(children,key);
  }
  function appendGroup(parent, key) {
    let draftHere = draft && draft.folder === key;
    for (const child of libraryChildren[key] || []) {
      if (child.kind === "folder") appendFolder(parent,child.key);
      else {
        if (draftHere) { parent.append(noteRow(draft)); draftHere = false; }
        const note = noteItems.get(child.key);
        if (note) parent.append(noteRow(note));
      }
    }
    if (draftHere) parent.append(noteRow(draft));
  }
  if (draft?.folder && !libraryFolders.includes(draft.folder)) fragment.append(noteRow(draft));
  appendGroup(fragment,"");
  byId("library-root").setAttribute("aria-pressed", String(!selectedFolder));
  return fragment;
}

function setLibraryDrag(row, kind, key) {
  row.draggable = true;
  row.dataset.itemKind = kind;
  row.dataset.itemKey = key || "";
  row.ondragstart = event => {
    if (editingLocked || composing || event.target.closest(".library-more")) { event.preventDefault(); return; }
    const rows = kind === "note" && selectedNoteKeys.has(key) ?
      visibleNoteRows().filter(item => selectedNoteKeys.has(item.dataset.itemKey)) : [row];
    const keys = rows.length > 1 ? rows.map(item => item.dataset.itemKey) : [key];
    draggedItem = {kind,key,keys,rows};
    event.dataTransfer.setData("application/x-zhijian-note", key || "draft");
    event.dataTransfer.effectAllowed = "move";
    for (const item of rows) item.classList.add("item-dragging");
    closeLibraryMenu();
  };
  row.ondragend = clearLibraryDrag;
}

function clearLibraryDrag() {
  for (const row of draggedItem?.rows || []) row.classList.remove("item-dragging");
  draggedItem = null;
  markDrop(null);
}

function markDrop(row, position) {
  if (row === dropMark && row?.dataset.drop === position) return;
  dropMark?.removeAttribute("data-drop");
  dropMark = row;
  if (row) row.dataset.drop = position;
}

function dropLocation(event) {
  const root = byId("library-root-drop"), list = byId("note-list");
  if (root.contains(event.target)) return {row:root, position:"first", folder:""};
  if (!list.contains(event.target)) return null;
  const row = event.target.closest("[data-item-kind]");
  if (!row) return {row:list,position:"last",folder:""};
  const {itemKind:kind,itemKey:key} = row.dataset;
  if (!key || draggedItem.keys.includes(key)) return null;
  const rect = row.getBoundingClientRect();
  const ratio = (event.clientY - rect.top) / rect.height;
  if (kind === "folder" && ratio >= .24 && ratio <= .76) {
    if (draggedItem.kind === "folder" && inFolder(key,draggedItem.key)) return null;
    return {row,position:"first",folder:key};
  }
  const folder = parentFolder(key);
  if (draggedItem.kind === "folder" && inFolder(folder,draggedItem.key)) return null;
  return {row,position:ratio < .5 ? "before" : "after",folder,anchor:key};
}

function movedPath(path, old, next) {
  return path && inFolder(path,old) ? next + path.slice(old.length) : path;
}

function remapFolder(old, next) {
  if (old === next) return;
  const updated = [...openFolders].map(path => movedPath(path,old,next));
  openFolders.clear();
  updated.forEach(path => openFolders.add(path));
  selectedFolder = movedPath(selectedFolder,old,next);
  if (current && !current.key) {
    current.folder = movedPath(current.folder,old,next);
    updateBreadcrumbs();
  }
}

async function moveNoteFields(key,folder,active) {
  const note = active ? current : fromFile(await request("open",{key}));
  const images = folder !== note.folder && note.text.includes("![") ?
    exportImageLinks(note.text,await getSourceParser()) : [];
  return {key,folder,version:note.version,images};
}

async function followMovedNote(file) {
  const next = fromFile(file);
  const repaint = next.text !== current.text;
  if (repaint) {
    rememberEditorView();
    activeBlock = null;
    closeBlockMenu();
  }
  remapNoteSelection(current.key,next.key);
  Object.assign(current,next,{view:current.view});
  documentLocation(next.folder);
  remember(next.key);
  updateHeader(); count();
  if (repaint) await showEditor();
}

function moveFromList(item, location) {
  const editorNote = current?.external ? null : current;
  const activeKey = editorNote?.key;
  return transition(() => moveLibraryItems(item,location,editorNote,activeKey),false);
}

async function moveLibraryItems(item, location, editorNote, activeKey) {
  let position = location.position, anchor = location.anchor, moved = 0;
  if (anchor && anchor === activeKey) anchor = editorNote.key;
  try {
    for (const originalKey of item.keys) {
      const active = item.kind === "note" && editorNote && originalKey === activeKey;
      if (active && !current.key) await flush(true);
      const key = active ? current.key : originalKey;
      if (!position && item.kind === "note" && parentFolder(key) === location.folder) continue;
      const fields = item.kind === "note" ? await moveNoteFields(key,location.folder,active) : {key,folder:location.folder};
      const result = await request("move",{...fields,kind:item.kind,position,anchor});
      moved++;
      if (position) { position = "after"; anchor = result.key; }
      if (item.kind === "folder") {
        remapFolder(key,result.key);
        if (current?.key && result.key !== key && inFolder(current.key,key))
          await followMovedNote(await request("open",{key:movedPath(current.key,key,result.key)}));
      } else if (active) {
        await followMovedNote(result.file);
      } else {
        remapNoteSelection(key,result.key);
      }
    }
  } catch (error) {
    if (item.keys.length > 1 && moved) throw new Error("已移动 " + moved + " 篇笔记。" + error.message);
    throw error;
  } finally {
    if (moved) {
      byId("search").value = "";
      await reloadLibrary();
      selectLibraryFolder(location.folder);
      renderList();
    }
  }
  return moved;
}

async function deleteLibraryNotes(keys, editorNote, activeKey) {
  const targets = [];
  for (const originalKey of keys) {
    const active = editorNote && originalKey === activeKey;
    const key = active ? editorNote.key : originalKey;
    const version = active ? editorNote.version : (await request("open",{key})).version;
    targets.push({key,version});
  }
  const previous = notes.map(note => note.key), deleted = new Set();
  try {
    for (const item of targets) {
      await request("deleteNote",item);
      deleted.add(item.key);
    }
  } catch (error) {
    if (deleted.size) throw new Error("已删除 " + deleted.size + " 篇笔记。" + error.message);
    throw error;
  } finally {
    if (deleted.size) {
      for (const key of deleted) remapNoteSelection(key,null);
      await reloadLibrary();
      if (editorNote && deleted.has(editorNote.key)) {
        const at = previous.indexOf(editorNote.key);
        const nearby = [...previous.slice(at+1), ...previous.slice(0,Math.max(0,at)).reverse()];
        const remaining = new Set(notes.map(note => note.key));
        const nextKey = nearby.find(key => remaining.has(key)) || notes[0]?.key;
        let next;
        try { if (nextKey) next = fromFile(await request("open",{key:nextKey})); }
        finally { await selectDocument(next || draft()); }
      } else renderList();
    }
  }
  return deleted.size;
}

function initLibraryDrag() {
  const sidebar = byId("notes-pane");
  sidebar.addEventListener("dragover",event => {
    if (!draggedItem || editingLocked) return;
    const target = dropLocation(event);
    if (!target) { markDrop(null); return; }
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    markDrop(target.row, target.anchor ? target.position : "inside");
  });
  sidebar.addEventListener("dragleave",event => {
    if (!(event.relatedTarget instanceof Node) || !sidebar.contains(event.relatedTarget)) markDrop(null);
  });
  sidebar.addEventListener("drop",event => {
    if (!draggedItem) return;
    const target = dropLocation(event), item = draggedItem;
    event.preventDefault();
    clearLibraryDrag();
    if (target) moveFromList(item,target);
  });
}

function scheduleLibraryRefresh() {
  clearTimeout(libraryRefreshTimer);
  libraryRefreshTimer = setTimeout(async () => {
    if (current?.external) return;
    if (editingLocked || composing || draggedItem || document.querySelector("dialog[open],#library-menu:not([hidden])")) {
      scheduleLibraryRefresh(); return;
    }
    const active = current, previousNotes = notes, previousChildren = libraryChildren;
    try {
      if (!await reloadLibrary()) return;
      if (active === current && active?.key && !dirty() && !editingLocked) {
        const info = notes.find(note => note.key === active.key);
        if (!info) {
          await transition(async () => {
            const next = notes[0] ? fromFile(await request("open",{key:notes[0].key})) : draft();
            await selectDocument(next);
            notice("当前笔记已在外部移动或删除。");
          },false);
        } else if (active.modified !== info.modified) {
          const file = await request("open",{key:active.key});
          if (current === active && !dirty() && !editingLocked) {
            if (file.version !== active.version) await transition(() => followMovedNote(file),false);
            else active.modified = info.modified;
          }
        }
      }
      if (!sameLibraryRows(previousNotes,previousChildren)) renderList();
    } catch (error) { notice(error.message,true); }
  },160);
}

function placePopup(menu, anchor) {
  menu.hidden = false;
  const rect = anchor.getBoundingClientRect();
  menu.style.left = Math.max(4, Math.min(rect.left, innerWidth - menu.offsetWidth - 4)) + "px";
  menu.style.top = (rect.bottom + 4 + menu.offsetHeight <= innerHeight ? rect.bottom + 4 :
    Math.max(4, rect.top - menu.offsetHeight - 4)) + "px";
}

function closeLibraryMenu(restoreFocus = false) {
  const trigger = byId("library-root-actions");
  byId("library-menu").hidden = true;
  if (trigger.getAttribute("aria-expanded") === "true") {
    trigger.setAttribute("aria-expanded","false");
    if (restoreFocus) trigger.focus({preventScroll:true});
  }
}

function addLibraryAction(menu, action, label, run) {
  const button = document.createElement("button");
  button.type = "button";
  button.setAttribute("role","menuitem");
  button.dataset.action = action;
  button.textContent = label;
  button.onclick = () => {
    if (editingLocked) return;
    closeLibraryMenu(true);
    run();
  };
  menu.append(button);
  return button;
}

function showFolderBranch(key, expand) {
  const anchor = key ? captureLibraryAnchor(libraryRow("folder",key)) : null;
  byId("search").value = "";
  if (expand) {
    expandFolderPath(key);
    for (const folder of libraryFolders) if (!key || inFolder(folder,key)) openFolders.add(folder);
  } else collapseFolderBranch(key);
  renderList(anchor);
}

function sortLibraryFolder(folder, by) {
  const anchor = folder ? captureLibraryAnchor(libraryRow("folder",folder)) : null;
  return transition(async () => {
    const revision = ++libraryRevision;
    const index = await request("sortFolder",{folder,by});
    if (revision !== libraryRevision) return;
    useLibraryIndex(index);
    renderList(anchor);
  },false);
}

function addBranchActions(menu, folder) {
  function divider() {
    const line = document.createElement("div");
    line.setAttribute("role","separator");
    menu.append(line);
  }
  if (menu.childElementCount) divider();
  addLibraryAction(menu,"expandAll","全部展开",() => showFolderBranch(folder,true));
  addLibraryAction(menu,"collapseAll","全部收起",() => showFolderBranch(folder,false));
  divider();
  const currentSort = librarySorts[folder];
  for (const [by,label] of [["created","创建时间"],["modified","修改时间"],["name","文件名"]]) {
    const button = addLibraryAction(menu,"sort-"+by,"按"+label+"排序",() => sortLibraryFolder(folder,by));
    const checked = currentSort?.by === by;
    button.setAttribute("role","menuitemradio");
    button.setAttribute("aria-checked",String(checked));
    if (checked) {
      const direction = document.createElement("span");
      direction.className = "sort-direction";
      direction.textContent = currentSort.descending ? "↓ 降序" : "↑ 升序";
      button.title = currentSort.descending ? "再次点击切换为升序" : "再次点击切换为降序";
      button.append(direction);
    }
  }
  if (currentSort)
    addLibraryAction(menu,"sort-manual","恢复原顺序",() => sortLibraryFolder(folder,"manual"));
}

function addLibraryMenu(row, kind, key) {
  const more = document.createElement("button");
  more.type = "button";
  more.className = "library-more";
  more.textContent = "⋯";
  more.title = kind === "folder" ? "文件夹操作" : "笔记操作";
  more.setAttribute("aria-label", (key ? leafName(key) : "当前草稿") + "的操作");
  more.setAttribute("aria-haspopup", "menu");
  function open(event) {
    event.preventDefault();
    if (editingLocked) return;
    closeLibraryMenu();
    const menu = byId("library-menu");
    menu.replaceChildren();
    const keys = kind === "note" && selectedNoteKeys.has(key) ?
      visibleNoteRows().map(item => item.dataset.itemKey).filter(note => selectedNoteKeys.has(note)) : [];
    const actions = kind === "folder" ? [["child","新建子文件夹"],["rename","重命名"],["moveFolder","移动文件夹"],["remove","删除空文件夹"]] :
      keys.length > 1 ? [["moveNotes","批量移动…"],["deleteNotes","批量删除…"]] :
      [["renameNote","重命名…"], ...(key ? [["cloneNote","克隆笔记"],["moveNote","移动笔记"]] : []),
        ["saveAs","另存为…"],["deleteNote","删除笔记"]];
    for (const [action, label] of actions) {
      addLibraryAction(menu,action,label,() => {
        if (action === "saveAs") saveNoteAs(key);
        else if (action === "cloneNote") cloneLibraryNote(key);
        else showFolderDialog(action,key,keys);
      });
    }
    if (kind === "folder") addBranchActions(menu,key);
    placePopup(menu, more);
    menu.firstElementChild.focus({preventScroll:true});
  }
  more.onclick = row.oncontextmenu = open;
  row.append(more);
}

function cloneLibraryNote(key) {
  const active = !current?.external && current?.key === key ? current : null;
  return transition(async () => {
    const file = await request("cloneNote",{key:active?.key || key});
    await reloadLibrary();
    byId("search").value = "";
    await selectDocument(fromFile(file));
    libraryRow("note",file.info.key)?.scrollIntoView({block:"nearest"});
    notice("已克隆笔记。");
  });
}

async function renameLibraryNote(key, title, active) {
  const target = active ? active.key : key;
  const anchor = captureLibraryAnchor(libraryRow("note",target));
  let file;
  if (target) {
    const version = active?.version ?? (await request("open",{key:target})).version;
    file = await request("moveNote",{key:target,folder:parentFolder(target),title,version});
  } else {
    if (!active) throw new Error("找不到要重命名的笔记。");
    file = await request("save",{folder:active.folder,text:active.text,title,exactName:true});
    file.text = active.text;
  }
  if (active) {
    await followMovedNote(file);
    if (!target) { selectOnlyNote(file.info.key); status("saved","已保存"); }
  } else remapNoteSelection(target,file.info.key);
  await reloadLibrary();
  renderList(anchor ? {...anchor,key:file.info.key} : null);
}

function showFolderDialog(action, key, keys = []) {
  const dialog = byId("folder-dialog"), field = byId("folder-name"), target = byId("folder-parent");
  const naming = ["child","rename","renameNote"].includes(action);
  const choosing = ["moveNote","moveFolder","moveNotes"].includes(action);
  const batch = action === "moveNotes" || action === "deleteNotes";
  const confirm = byId("folder-confirm"), cancel = byId("folder-cancel");
  const removing = ["deleteNote","deleteNotes","remove"].includes(action);
  byId("folder-title").textContent = {child:"新建文件夹",rename:"重命名文件夹",moveNote:"移动笔记",
    renameNote:"重命名笔记",moveFolder:"移动文件夹",remove:"删除空文件夹",deleteNote:"删除笔记",
    moveNotes:"批量移动笔记",deleteNotes:"批量删除笔记"}[action];
  confirm.textContent = action === "deleteNotes" ? "删除 " + keys.length + " 篇" : removing ? "删除" : "确定";
  confirm.classList.toggle("danger-button",removing);
  byId("folder-name-label").hidden = !naming;
  byId("folder-parent-label").hidden = !choosing;
  byId("folder-info").hidden = naming && action === "rename";
  byId("folder-info").textContent = action === "deleteNotes" ? "本次将删除 " + keys.length + " 篇笔记，并将它们移入已删除笔记目录。" :
    action === "moveNotes" ? "选择 " + keys.length + " 篇所选笔记的目标文件夹。" :
    action === "renameNote" ? "保留 Markdown 文件的扩展名。" :
    action === "child" ? "所在位置：" + (key || "我的笔记") :
    action === "deleteNote" ? "将「" + (notes.find(note => note.key === key)?.title || current?.title || "未命名笔记") + "」移入已删除笔记。" : key;
  byId("folder-error").hidden = true;
  field.value = action === "rename" ? leafName(key) :
    action === "renameNote" ? (key ? notes.find(note => note.key === key)?.title : current?.title) || "" : "";
  field.required = naming;
  target.replaceChildren();
  if (choosing) {
    for (const folder of ["", ...libraryFolders]) {
      if (action === "moveFolder" && inFolder(folder, key)) continue;
      target.add(new Option(folder || "我的笔记", folder));
    }
    target.value = parentFolder(key);
  }
  dialog.showModal();
  if (naming) { field.focus(); field.select(); } else (choosing ? target : cancel).focus();
  const original = current;
  const originalKey = original?.key;
  const activeNote = ["moveNote","deleteNote","renameNote"].includes(action) && !original?.external && original?.key === key;
  byId("folder-form").onsubmit = event => {
    event.preventDefault();
    if (editingLocked) return;
    if (batch) {
      const folder = target.value;
      confirm.disabled = cancel.disabled = true;
      transition(async () => {
        try {
          if (action === "moveNotes") {
            const moved = await moveLibraryItems({kind:"note",keys},{folder},original,originalKey);
            notice(moved ? "已移动 " + moved + " 篇笔记。" : "所选笔记已在该文件夹。");
          } else {
            const deleted = await deleteLibraryNotes(keys,original,originalKey);
            notice("已删除 " + deleted + " 篇笔记。");
          }
        } finally { dialog.close(); }
      },false).finally(() => { confirm.disabled = cancel.disabled = false; });
      return;
    }
    transition(async () => {
      try {
        if (action === "renameNote") {
          await renameLibraryNote(key,field.value.trim(),activeNote ? original : null);
          dialog.close();
          notice("已重命名笔记。");
          return;
        }
        let nextFolder = null, reopened = null, replacement = null;
        if (action === "child") nextFolder = await request("createFolder", {folder:key, title:field.value.trim()});
        else if (action === "remove") await request("removeFolder", {key});
        else if (action === "deleteNote") {
          const target = activeNote ? original.key : key;
          if (target) {
            const index = notes.findIndex(note => note.key === target);
            replacement = notes[index + 1] || notes[index - 1];
            const version = activeNote ? original.version : (await request("open",{key:target})).version;
            await request("deleteNote",{key:target,version});
          }
          notice("笔记已删除。");
        }
        else if (action === "moveNote") {
          const file = await request("moveNote", await moveNoteFields(activeNote ? original.key : key,target.value,activeNote));
          if (activeNote) reopened = fromFile(file);
          nextFolder = file.info.folder;
        } else {
          const parent = action === "rename" ? parentFolder(key) : target.value;
          const name = action === "rename" ? field.value.trim() : leafName(key);
          if (parent === parentFolder(key) && name === leafName(key)) { dialog.close(); return; }
          nextFolder = await request("moveFolder", {key, folder:parent, title:name});
          remapFolder(key,nextFolder);
          if (original?.key && inFolder(original.key, key))
            reopened = fromFile(await request("open", {key:nextFolder + original.key.slice(key.length)}));
        }
        await reloadLibrary();
        dialog.close();
        if (action === "deleteNote" && activeNote)
          await selectDocument(replacement ? fromFile(await request("open",{key:replacement.key})) : draft());
        else if (reopened) await followMovedNote(reopened);
        if (nextFolder !== null) { selectLibraryFolder(nextFolder); useForNewNotes(nextFolder); }
        if (action === "remove" && original && !original.key && inFolder(original.folder, key)) {
          original.folder = parentFolder(key);
          updateBreadcrumbs();
        }
        byId("search").value = "";
        renderList();
      } catch (error) {
        byId("folder-error").textContent = error.message;
        byId("folder-error").hidden = false;
      }
    }, false);
  };
}

function initFolders() {
  initLibraryDrag();
  byId("import-folder").onclick = importFolder;
  {
    const trigger = byId("import-actions"), menu = byId("import-options");
    const close = () => { menu.hidden = true; trigger.setAttribute("aria-expanded","false"); };
    trigger.onclick = () => {
      if (!menu.hidden || editingLocked) { close(); return; }
      placePopup(menu,trigger); trigger.setAttribute("aria-expanded","true"); menu.querySelector("button").focus();
    };
    menu.addEventListener("click", close);
    document.addEventListener("pointerdown", e => { if (!menu.contains(e.target) && !trigger.contains(e.target)) close(); });
    document.addEventListener("focusin", e => { if (!menu.contains(e.target) && e.target !== trigger) close(); });
    menu.onkeydown = e => {
      if (e.key === "Escape") { close(); trigger.focus(); }
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const buttons = [...menu.querySelectorAll("button")], i = buttons.indexOf(document.activeElement);
        buttons[(i + (e.key === "ArrowDown" ? 1 : -1) + buttons.length) % buttons.length].focus();
      }
    };
  }
  byId("new-folder").onclick = () => { toggleNewMenu(false); showFolderDialog("child", selectedFolder); };
  byId("library-root").onclick = () => revealLibraryFolder("");
  const rootActions = byId("library-root-actions"), libraryMenu = byId("library-menu");
  function openRootMenu() {
    if (editingLocked) return;
    libraryMenu.replaceChildren();
    addBranchActions(libraryMenu,"");
    placePopup(libraryMenu,rootActions);
    rootActions.setAttribute("aria-expanded","true");
    libraryMenu.firstElementChild.focus({preventScroll:true});
  }
  rootActions.onclick = () => {
    if (rootActions.getAttribute("aria-expanded") === "true") closeLibraryMenu();
    else openRootMenu();
  };
  byId("library-root-drop").oncontextmenu = event => {
    event.preventDefault();
    openRootMenu();
  };
  byId("folder-cancel").onclick = () => byId("folder-dialog").close();
  byId("folder-dialog").addEventListener("cancel",event => {
    if (byId("folder-confirm").disabled) event.preventDefault();
  });
  document.addEventListener("pointerdown", e => {
    if (!e.target.closest("#library-menu,#library-root-actions,.library-more")) closeLibraryMenu();
  });
  document.addEventListener("focusin", e => {
    if (rootActions.getAttribute("aria-expanded") === "true" && e.target !== rootActions && !libraryMenu.contains(e.target)) closeLibraryMenu();
  });
  document.addEventListener("keydown", e => {
    if (e.key === "Escape" && !libraryMenu.hidden) closeLibraryMenu(true);
  });
}
