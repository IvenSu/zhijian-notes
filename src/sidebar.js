"use strict";

const selectedNoteKeys = new Set();
let noteSelectionAnchor = "";
let noteTooltipTimer;

function visibleNoteRows() {
  return [...byId("note-list").querySelectorAll('.library-note:not([data-item-key=""])')]
    .filter(row => !row.closest("[hidden]"));
}

function libraryRow(kind, key) {
  return byId("note-list").querySelector('[data-item-kind="' + kind +
    '"][data-item-key="' + CSS.escape(key || "") + '"]');
}

function captureLibraryAnchor(row) {
  if (!row) return null;
  return {kind:row.dataset.itemKind,key:row.dataset.itemKey,
    offset:row.getBoundingClientRect().top - byId("note-list").getBoundingClientRect().top};
}

function selectOnlyNote(key) {
  selectedNoteKeys.clear();
  noteSelectionAnchor = key || "";
  if (key) selectedNoteKeys.add(key);
}

function remapNoteSelection(oldKey, newKey) {
  if (oldKey === newKey) return;
  if (selectedNoteKeys.delete(oldKey) && newKey) selectedNoteKeys.add(newKey);
  if (noteSelectionAnchor === oldKey) noteSelectionAnchor = newKey || "";
}

function updateNoteSelection() {
  const list = byId("note-list");
  for (const button of list.querySelectorAll('.note-item[aria-pressed="true"]')) {
    if (!selectedNoteKeys.has(button.parentElement.dataset.itemKey)) button.setAttribute("aria-pressed","false");
  }
  if (selectedNoteKeys.size === 1) {
    const [key] = selectedNoteKeys;
    const row = libraryRow("note",key);
    if (row && !row.closest("[hidden]")) row.firstElementChild.setAttribute("aria-pressed","true");
    else selectedNoteKeys.clear();
  } else if (selectedNoteKeys.size) {
    const unseen = new Set(selectedNoteKeys);
    for (const row of visibleNoteRows()) {
      if (unseen.delete(row.dataset.itemKey)) row.firstElementChild.setAttribute("aria-pressed","true");
    }
    for (const key of unseen) selectedNoteKeys.delete(key);
  }
  const count = byId("note-count"), multiple = selectedNoteKeys.size > 1;
  count.classList.toggle("has-selection",multiple);
  count.textContent = multiple ? "已选 " + selectedNoteKeys.size : count.dataset.total;
}

function selectNoteWithModifier(key, event) {
  if (!key || editingLocked) return;
  if (event.shiftKey) {
    const keys = visibleNoteRows().map(row => row.dataset.itemKey);
    const end = keys.indexOf(key);
    if (end < 0) return;
    let start = keys.indexOf(noteSelectionAnchor);
    if (start < 0) {
      start = end;
      noteSelectionAnchor = key;
    }
    if (!event.ctrlKey) selectedNoteKeys.clear();
    const range = keys.slice(Math.min(start,end),Math.max(start,end)+1);
    for (const selected of range) selectedNoteKeys.add(selected);
  } else {
    if (!selectedNoteKeys.delete(key)) selectedNoteKeys.add(key);
    noteSelectionAnchor = key;
  }
  updateNoteSelection();
}

function hideNoteTooltip() {
  clearTimeout(noteTooltipTimer);
  byId("note-name-tooltip").hidden = true;
}

function initNoteTooltip() {
  const list = byId("note-list");
  const tip = byId("note-name-tooltip");
  function showFor(button, delay) {
    hideNoteTooltip();
    const name = button.querySelector(".note-name");
    if (name.scrollWidth <= name.clientWidth) return;
    noteTooltipTimer = setTimeout(() => {
      if (!name.isConnected || !name.clientWidth || name.scrollWidth <= name.clientWidth) return;
      const key = button.parentElement.dataset.itemKey;
      tip.textContent = key ? leafName(key) : name.textContent;
      placePopup(tip,name);
    },delay);
  }
  list.addEventListener("pointerover",event => {
    const button = event.target.closest(".note-item");
    if (!event.buttons && button && !button.contains(event.relatedTarget)) showFor(button,380);
  });
  list.addEventListener("pointerout",event => {
    const button = event.target.closest(".note-item");
    if (button && !button.contains(event.relatedTarget)) hideNoteTooltip();
  });
  list.addEventListener("focusin",event => {
    if (event.target.matches(".note-item:focus-visible")) showFor(event.target,380);
  });
  list.addEventListener("focusout",hideNoteTooltip);
  list.addEventListener("scroll",hideNoteTooltip,{passive:true});
  list.addEventListener("dragstart",hideNoteTooltip);
  document.addEventListener("pointerdown",hideNoteTooltip);
  window.addEventListener("blur",hideNoteTooltip);
  list.addEventListener("keydown",event => {
    if (event.key !== "Escape") return;
    hideNoteTooltip();
    if (selectedNoteKeys.size > 1) {
      selectOnlyNote(current?.external ? null : current?.key);
      updateNoteSelection();
    }
  });
}

function initSidebarResize() {
  const workspace = byId("workspace"), sidebar = byId("notes-sidebar"), divider = byId("sidebar-divider");
  const storageKey = "zhijian-notes.sidebar.width";
  let drag;
  function setWidth(width) {
    workspace.style.setProperty("--sidebar-width",Math.round(width)+"px");
  }
  function saveWidth() {
    const width = sidebar.offsetWidth;
    setWidth(width);
    try { localStorage.setItem(storageKey,String(width)); } catch (_) {}
    scheduleOutline(0);
  }
  try {
    const saved = Number(localStorage.getItem(storageKey) ?? localStorage.getItem("jianjian.sidebar.width"));
    if (Number.isFinite(saved) && saved > 0) setWidth(saved);
  } catch (_) {}
  new ResizeObserver(() => {
    if (!sidebar.offsetWidth) return;
    divider.setAttribute("aria-valuemax",String(Math.floor(Math.min(520,innerWidth/2))));
    divider.setAttribute("aria-valuenow",String(sidebar.offsetWidth));
    hideNoteTooltip();
  }).observe(sidebar);
  divider.onpointerdown = event => {
    if (event.button !== 0 || drag) return;
    event.preventDefault();
    divider.setPointerCapture(event.pointerId);
    drag = {id:event.pointerId,x:event.clientX,width:sidebar.offsetWidth,
      previous:workspace.style.getPropertyValue("--sidebar-width")};
    workspace.classList.add("resizing-sidebar");
    window.addEventListener("pointermove",moveDrag,true);
    window.addEventListener("pointerup",endDrag,true);
    window.addEventListener("pointercancel",endDrag,true);
    window.addEventListener("blur",cancelDrag);
  };
  function moveDrag(event) {
    if (drag?.id !== event.pointerId) return;
    if (event.pointerType === "mouse" && !event.buttons) { cancelDrag(); return; }
    setWidth(drag.width + event.clientX - drag.x);
  }
  function endDrag(event) {
    if (drag?.id !== event.pointerId) return;
    finishDrag(event.type === "pointerup");
  }
  function cancelDrag() { finishDrag(false); }
  function finishDrag(commit) {
    if (!drag) return;
    if (commit && sidebar.offsetWidth && sidebar.offsetWidth !== drag.width) saveWidth();
    else workspace.style.setProperty("--sidebar-width",drag.previous);
    drag = null;
    workspace.classList.remove("resizing-sidebar");
    window.removeEventListener("pointermove",moveDrag,true);
    window.removeEventListener("pointerup",endDrag,true);
    window.removeEventListener("pointercancel",endDrag,true);
    window.removeEventListener("blur",cancelDrag);
  }
  divider.onlostpointercapture = endDrag;
  divider.onkeydown = event => {
    if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
    event.preventDefault();
    setWidth(sidebar.offsetWidth + (event.key === "ArrowRight" ? 16 : -16));
    saveWidth();
  };
}
