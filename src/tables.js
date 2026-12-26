"use strict";

let writingParser;
const tableViews = new Map();
const minColumnWidth = 48;
const tableWidthMarker = /<!-- (?:zhijian-notes-colwidth|(?:知白|简笺)列宽) (\d+(?:,\d+)*) -->/;
let tableFrame = 0, tableSerial = 0, tableDrag = null;
let tableLayoutDirty = false, codeLayoutDirty = false, layoutObserver;
let tableTextMeasure;

function rowReader(line) {
  const trimmed = line.trim();
  if (!trimmed || /^(?:[-*+] |#{1,6} |>|!?\[.*?\]\s*:)/.test(trimmed)) return null;
  if (trimmed.includes("|")) return s => {
    const row = s.trim().replace(/^\||(?<!\\)\|$/g, "");
    return row.includes("|") ? row.split(/(?<!\\)\|/).map(v => v.trim()) : [];
  };
  const columns = trimmed.split(/\s+/);
  if (columns.length >= 2 && /^(链接|网址|URL|link)$/i.test(columns.at(-1))) {
    return s => {
      if (s === line) return columns;
      if (s.includes("\t")) {
        const cells = s.split("\t").map(v=>v.trim());
        if (cells.length === columns.length) return cells;
      }
      const match = s.trim().match(/^(.*?)\s+(https?:\/\/\S+)$/i);
      if (!match) return [];
      if (columns.length === 2) return [match[1], match[2]];
      const numeric = columns.length === 3 && match[1].match(/^(.*?)\s+(\d+(?:\.\d+)?)$/);
      if (numeric) return [numeric[1], numeric[2], match[2]];
      return [...match[1].split(/\s{2,}/), match[2]];
    };
  }
  if (line.includes("\t")) return s => s.includes("\t") ? s.split("\t").map(v => v.trim()) : [];
  if (/\S(?: {2,}|\u3000+)\S/.test(trimmed)) return s => s.trim().split(/(?: {2,}|\u3000+)/);
  return null;
}

function recognizeTables(text) {
  if (!text.includes("\n") || !/[\t|　]| {2,}|https?:\/\//i.test(text)) return text;
  const lines = text.split("\n"), changes = [];
  let eligible;
  for (let start = 0; start + 1 < lines.length; start++) {
    if (eligible && !eligible[start]) continue;
    const read = rowReader(lines[start]);
    if (!read) continue;
    const header = read(lines[start]);
    if (header.length < 2 || !header.some(v => v.trim())) continue;
    const firstRow = lines[start + 1].trim() ? start + 1 : start + 2;
    if (!lines[firstRow]?.trim()) continue;
    const firstCells = read(lines[firstRow]);
    if (firstCells.length !== header.length || firstCells.every(v => !v)) continue;
    if (!eligible) {
      eligible = new Uint8Array(lines.length);
      for (const token of markdownBlocks(text)) {
        if (token.type === "paragraph_open" && token.level === 0) eligible.fill(1,token.map[0],token.map[1]);
      }
    }
    if (!eligible[start] || !eligible[firstRow]) continue;
    const rows = [header,firstCells];
    let end = firstRow;
    for (let i = firstRow + 1; i < lines.length; i++) {
      if (!lines[i].trim() && lines[i + 1]?.trim()) i++;
      if (!eligible[i]) break;
      const cells = read(lines[i]);
      if (cells.length !== header.length || cells.every(v => !v)) break;
      rows.push(cells);
      end = i;
    }
    const format = cells => "| " + cells.map(v => v.replace(/(?<!\\)\|/g, "\\|")).join(" | ") + " |";
    rows.splice(1, 0, header.map(() => "---"));
    const before = start && lines[start-1].trim() ? "\n" : "";
    const after = end+1 < lines.length && lines[end+1].trim() ? "\n" : "";
    changes.push({start, end, value:before + rows.map(format).join("\n") + after});
    start = end;
  }
  for (const edit of changes.reverse()) lines.splice(edit.start, edit.end-edit.start+1, edit.value);
  return changes.length ? lines.join("\n") : text;
}

// Markdown has no column-width syntax. A comment beside its table keeps the file portable.
function markdownParser() {
  const parser = self.markdownit({html:true});
  parser.block.ruler.before("fence", "note-literal", (state, start, end, silent) => {
    const line = n => state.src.slice(state.bMarks[n] + state.tShift[n], state.eMarks[n]).trimEnd();
    const delimiter = line(start);
    const yaml = start === 0 && delimiter === "---";
    if (!yaml && delimiter !== "$$") return false;
    for (let n = start + 1; n < end; n++) {
      const value = line(n);
      if (value !== delimiter && !(yaml && value === "...")) continue;
      if (!silent) state.line = n + 1;
      return true;
    }
    return false;
  });
  return parser;
}

function markdownBlocks(markdown) {
  const tokens = [];
  writingParser.block.parse(markdown, writingParser, {}, tokens);
  return tokens;
}
function tableLines(markdown) {
  return markdownBlocks(markdown).filter(t => t.type === "table_open").map(t => t.map[0]);
}
function tableWidthComment(widths) {
  return "<!-- zhijian-notes-colwidth " + widths.join(",") + " -->";
}

function prepareWriting(text) {
  // An entire HTML document may include blank lines between its head and body.
  // Treat it as one literal block instead of splitting it into Markdown paragraphs.
  if (/^\s*(?:<!doctype\s+html[^>]*>\s*)?<html[\s>]/i.test(text) && /<\/html>\s*$/i.test(text)) {
    const literal = text.replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;");
    return {markdown:text,widths:[],html:'<div class="vditor-wysiwyg__block" data-type="html-block" data-block="0">' +
      '<pre><code>' + literal + '</code></pre><pre class="vditor-wysiwyg__preview" data-render="2"></pre></div>'};
  }
  const markdown = recognizeTables(text);
  if (!tableWidthMarker.test(markdown)) return {markdown, widths:[]};
  const lines = markdown.split("\n"), remove = [], widths = [];
  for (const line of tableLines(markdown)) {
    let at = line - 1;
    if (at >= 0 && !lines[at].trim()) at--;
    const marker = lines[at]?.trim(), match = marker?.match(tableWidthMarker);
    const sizes = match && match[0] === marker ? match[1].split(",").map(Number) : null;
    widths.push(sizes && sizes.every(w => w >= minColumnWidth && w <= 5000) ? sizes : null);
    if (widths.at(-1)) remove.push(at);
  }
  for (const at of remove.reverse()) lines.splice(at, 1);
  return {markdown:lines.join("\n"), widths};
}

function withTableWidths(markdown) {
  const views = Array.from(tableViews.values());
  if (!views.some(v => v.widths)) return markdown;
  if (views.some(v => !v.table.isConnected)) refreshTables();
  const tables = writingTables(), locations = tableLines(markdown), lines = markdown.split("\n");
  for (let i = locations.length - 1; i >= 0; i--) {
    const widths = tableViews.get(tables[i])?.widths;
    if (widths) lines.splice(locations[i], 0, tableWidthComment(widths), "");
  }
  return lines.join("\n");
}

function writingTables() { return Array.from(writingBody().querySelectorAll("table[data-block]")); }

function renderColumnWidths(view, widths) {
  const key = widths.join(",");
  if (view.applied === key) return;
  view.applied = key;
  if (!view.style) {
    view.style = document.createElement("style");
    document.head.append(view.style);
  }
  const selector = '#rich table[data-table-view="' + view.id + '"]';
  view.style.textContent = widths.map((width,index) =>
    selector + " > :is(thead,tbody,tfoot) > tr > :is(td,th):nth-child(" + (index+1) + ")" +
    "{width:" + width + "px;min-width:" + width + "px;max-width:" + width + "px}").join("\n");
}

function measureTableColumns(table) {
  const first = table.rows[0];
  if (!first?.cells.length) return [];
  tableTextMeasure ??= document.createElement("canvas").getContext("2d");
  const style = getComputedStyle(first.cells[0]);
  tableTextMeasure.font = style.fontSize + " " + style.fontFamily;
  const padding = Math.ceil(parseFloat(style.paddingInlineStart) + parseFloat(style.paddingInlineEnd) + 2);
  const demand = cell => {
    const text = cell.textContent.trim().slice(0,120).replace(/\s+/g," ");
    const natural = Math.ceil(tableTextMeasure.measureText(text).width + padding);
    const longLink = cell.querySelector("a[href]") && /^https?:\/\/\S+$/i.test(text);
    return Math.max(minColumnWidth,Math.min(longLink ? 270 : 460,natural));
  };
  const columns = Array.from(first.cells,cell => {
    const preferred = demand(cell);
    return {label:Math.min(112,preferred),preferred};
  });
  const samples = Math.min(30,table.rows.length-1);
  for (let i = 1; i <= samples; i++) {
    const row = table.rows[Math.round(i*(table.rows.length-1)/samples)];
    for (let index = 0; index < columns.length && index < row.cells.length; index++)
      columns[index].preferred = Math.max(columns[index].preferred,demand(row.cells[index]));
  }
  return columns;
}

function fitTableColumns(columns, available) {
  const labels = columns.reduce((sum,column) => sum + column.label,0);
  const compact = labels > available;
  const minimum = compact ? columns.length * minColumnWidth : labels;
  const target = compact ? labels : columns.reduce((sum,column)=>sum+column.preferred,0);
  const ratio = Math.min(1,Math.max(0,(available-minimum)/Math.max(1,target-minimum)));
  return columns.map(column => {
    const lower = compact ? minColumnWidth : column.label;
    const upper = compact ? column.label : column.preferred;
    return Math.floor(lower + (upper-lower)*ratio);
  });
}

function setColumnWidths(view, widths) {
  view.widths = widths?.length === view.table.rows[0]?.cells.length ? widths : null;
  if (!view.widths) view.available = 0;
}

function fittedColumnWidths(view) {
  if (view.widths) return view.widths;
  const available = view.table.clientWidth;
  if (available < 1 || (view.demand && view.available === available)) return;
  view.demand ??= measureTableColumns(view.table);
  view.available = available;
  return fitTableColumns(view.demand,available-2);
}

function applyColumnWidths(view, widths) {
  setColumnWidths(view,widths);
  const layout = fittedColumnWidths(view);
  if (layout) renderColumnWidths(view,layout);
}
function cellSizes(table) { return Array.from(table.rows[0].cells, cell => Math.round(cell.getBoundingClientRect().width)); }

function resizeColumns(view, initial, column, delta) {
  const total = initial.reduce((a,b) => a+b, 0);
  const ratio = (total + delta) / Math.max(1,total);
  const widths = initial.map((w,i) => Math.round(Math.min(5000, Math.max(minColumnWidth, column < 0 ? w*ratio : i === column ? w+delta : w))));
  applyColumnWidths(view, widths);
  positionTables();
}
let selectedTable = null, tablePopoverNodes = null;
function setSelectedTable(table) {
  if (table === selectedTable) return;
  selectedTable = table;
  tablePopoverNodes = null;
  richHost.classList.toggle("table-selected",!!table);
  if (rich?.vditor.wysiwyg?.popover) delete rich.vditor.wysiwyg.popover.dataset.editorContext;
  scheduleTableLayout();
}
function tableAt(node) {
  const el = node?.nodeType === Node.ELEMENT_NODE ? node : node?.parentElement;
  return el && writingBody().contains(el) ? el.closest("table[data-block]") : null;
}
function syncSelectedTable() {
  if (richHost.hidden || mode !== "write") { setSelectedTable(null); return; }
  if (document.activeElement.closest(".vditor-panel,.table-controls") || tableDrag) return;
  const selection = getSelection(), start = tableAt(selection.anchorNode);
  setSelectedTable(writingBody().contains(document.activeElement) && start === tableAt(selection.focusNode) ? start : null);
}
function filterTablePopover(type, panel) {
  if (type === "table") {
    syncSelectedTable();
    if (selectedTable) {
      panel.querySelectorAll('[data-type="up"],[data-type="down"],[data-type="remove"]').forEach(button => button.remove());
      for (const button of panel.querySelectorAll("button")) button.title = (button.getAttribute("aria-label") || "").split("<")[0];
      tablePopoverNodes = Array.from(panel.childNodes);
      panel.dataset.editorContext = "table";
      scheduleTableLayout();
      return;
    }
  } else if (selectedTable && tableAt(getSelection().focusNode) === selectedTable && tablePopoverNodes) {
    // The editor asks again for links or inline code inside the same table cell.
    panel.replaceChildren(...tablePopoverNodes);
    panel.dataset.editorContext = "table";
    return;
  }
  delete panel.dataset.editorContext;
}

function beginTableDrag(event, view, column) {
  if (event.button !== 0 || editingLocked || !view) return;
  event.preventDefault();
  event.stopImmediatePropagation();
  if (tableAt(getSelection().focusNode) !== view.table) {
    const cell = event.target.closest("td,th") || view.table.rows[0].cells[0];
    writingBody().focus({preventScroll:true});
    getSelection().collapse(cell,0);
    setSelectedTable(view.table);
  }
  const initial = cellSizes(view.table), start = event.clientX, old = view.widths;
  const handle = event.currentTarget;
  if (handle.setPointerCapture && event.pointerId && event.isTrusted) handle.setPointerCapture(event.pointerId);
  document.body.classList.add("dragging-columns");
  tableDrag = view;
  function move(e) { if (e.pointerId === event.pointerId) resizeColumns(view, initial, column, e.clientX-start); }
  function finish(e) {
    if (e.pointerId !== event.pointerId) return;
    window.removeEventListener("pointermove", move, true);
    window.removeEventListener("pointerup", finish, true);
    window.removeEventListener("pointercancel", finish, true);
    document.body.classList.remove("dragging-columns");
    tableDrag = null;
    if (!visibleTables.has(view)) unmountTableTools(view);
    if (e.type === "pointercancel") applyColumnWidths(view, old);
    else if (view.widths !== old) readRich();
    scheduleTableLayout();
  }
  window.addEventListener("pointermove", move, true);
  window.addEventListener("pointerup", finish, true);
  window.addEventListener("pointercancel", finish, true);
}

function tableButton(label, text, cls) {
  const button = document.createElement("button");
  button.type = "button";
  button.title = label;
  button.setAttribute("aria-label", label);
  button.className = cls;
  button.textContent = text;
  return button;
}
function addTableView(table) {
  const id = String(++tableSerial);
  table.dataset.tableView = id;
  const view = {id,table,widths:null,demand:null,available:0};
  tableViews.set(table,view);
  return view;
}

function mountTableTools(view) {
  const {table} = view;
  const bar = document.createElement("div");
  bar.className = "table-controls";
  bar.hidden = true;
  const left = tableButton("向左滚动表格","‹","scroll-step");
  const right = tableButton("向右滚动表格","›","scroll-step");
  const track = document.createElement("input");
  track.type = "range"; track.min = 0; track.step = 1;
  track.setAttribute("aria-label","表格水平滚动位置");
  const grip = tableButton("拖动或按左右方向键调整表格宽度，双击恢复自动布局","↔","table-grip");
  Object.assign(view,{bar,left,right,track,grip});
  const step = direction => { table.scrollLeft += direction * Math.max(64, Math.round(table.clientWidth * .48)); syncTableScroll(view); };
  left.onclick = () => step(-1); right.onclick = () => step(1);
  track.oninput = () => { table.scrollLeft = Number(track.value); syncTableScroll(view); };
  grip.onpointerdown = e => beginTableDrag(e,view,-1);
  grip.ondblclick = () => {
    if (editingLocked || !view.widths) return;
    applyColumnWidths(view,null);
    readRich(); scheduleTableLayout();
  };
  grip.onkeydown = e => {
    if (!["ArrowLeft","ArrowRight"].includes(e.key)) return;
    e.preventDefault(); resizeColumns(view,cellSizes(table),-1,e.key === "ArrowRight" ? 24 : -24); readRich();
  };
  bar.onmousedown = e => { if (e.target.tagName === "BUTTON") e.preventDefault(); };
  view.onScroll = () => syncTableScroll(view);
  table.addEventListener("scroll",view.onScroll,{passive:true});
  bar.append(left, track, right, grip);
  byId("table-layer").append(bar);
}
function unmountTableTools(view) {
  if (!view.bar) return;
  view.table.removeEventListener("scroll",view.onScroll);
  view.bar.remove();
  view.bar = view.left = view.right = view.track = view.grip = view.onScroll = null;
}
function disposeTableView(view) {
  unmountTableTools(view);
  view.style?.remove();
  tableViews.delete(view.table);
}
function syncTableScroll(view) {
  const {table,left,right,track} = view;
  const max = Math.max(0, table.scrollWidth-table.clientWidth);
  track.hidden = left.hidden = right.hidden = max < 2;
  track.max = String(max); track.value = String(table.scrollLeft);
  left.disabled = table.scrollLeft <= 1; right.disabled = table.scrollLeft >= max-1;
}
// Blocks are in document order. Only read layout for the visible interval
// and retire controls that have just left the viewport.
function visibleBlocks(items,bounds,nodeOf,previous,hide) {
  const start = items.length < 32 ? 0 :
    upperBound(items,bounds.top-6,item => nodeOf(item).getBoundingClientRect().bottom);
  const visible = new Map();
  for (let i = start; i < items.length; i++) {
    const item = items[i], rect = nodeOf(item).getBoundingClientRect();
    if (rect.top > bounds.bottom) break;
    if (rect.bottom >= bounds.top-5 && rect.width) visible.set(item,rect);
  }
  for (const item of previous.keys()) if (!visible.has(item)) hide(item);
  return visible;
}

let tableOrder = [], visibleTables = new Map();
function positionTables() {
  const layer = byId("table-layer");
  if (!rich || richHost.hidden || mode !== "write") { layer.hidden = true; return; }
  const bounds = writingBody().getBoundingClientRect();
  const panel = rich.vditor.wysiwyg.popover;
  if (selectedTable?.isConnected && panel.dataset.editorContext === "table") {
    const rect = selectedTable.getBoundingClientRect();
    panel.style.setProperty("--table-limit",bounds.width+"px");
    const visible = rect.bottom > bounds.top && rect.top < bounds.bottom;
    panel.style.visibility = visible ? "visible" : "hidden";
    const top = rect.top - panel.offsetHeight - 5;
    panel.style.setProperty("--table-top", Math.max(4,top < bounds.top ? Math.min(bounds.top+4,rect.bottom-panel.offsetHeight) : top)+"px");
    panel.style.setProperty("--table-left", Math.max(bounds.left,Math.min(rect.left,bounds.right-panel.offsetWidth))+"px");
  }
  layer.hidden = false;
  Object.assign(layer.style,{left:bounds.left+"px",top:bounds.top+"px",width:bounds.width+"px",height:bounds.height+"px"});
  const near = {top:bounds.top-bounds.height,bottom:bounds.bottom+bounds.height};
  visibleTables = visibleBlocks(tableOrder,near,v=>v.table,visibleTables,view=>{
    if (view !== tableDrag) unmountTableTools(view);
  });
  // Measure only the working set. Reading cells of a skipped block forces layout.
  const layouts = [];
  for (const view of visibleTables.keys()) {
    const widths = fittedColumnWidths(view);
    if (widths) layouts.push([view,widths]);
  }
  let resized = false;
  for (const [view,widths] of layouts) {
    const previous = view.applied;
    renderColumnWidths(view,widths);
    resized ||= previous !== view.applied;
  }
  if (resized) scheduleEditorOverlays();
  for (const [view,original] of visibleTables) {
    const rect = resized ? view.table.getBoundingClientRect() : original;
    if (!view.bar) mountTableTools(view);
    const {table,bar} = view;
    view.grip.hidden = table !== selectedTable;
    bar.hidden = rect.bottom < bounds.top || rect.top >= bounds.bottom || !rect.width ||
      (view.grip.hidden && table.scrollWidth-table.clientWidth < 2);
    if (bar.hidden) continue;
    const contentWidth = table.rows[0]?.getBoundingClientRect().width || rect.width;
    bar.style.left = rect.left-bounds.left+"px";
    bar.style.top = Math.min(rect.bottom-bounds.top,bounds.height-22)+"px";
    bar.style.width = Math.min(rect.width, Math.max(32, contentWidth))+"px";
    syncTableScroll(view);
  }
}
function refreshTables(initialWidths) {
  if (!rich || richHost.hidden) { byId("table-layer").hidden = true; return; }
  const tables = writingTables();
  const tableSet = new Set(tables);
  const previous = Array.from(tableViews.values());
  const removed = previous.filter(v => !tableSet.has(v.table));
  const added = tables.filter(t => !tableViews.has(t));
  for (const view of removed) disposeTableView(view);
  for (let i = 0; i < tables.length; i++) {
    const table = tables[i];
    const existing = tableViews.get(table);
    const view = existing || addTableView(table);
    if (initialWidths) setColumnWidths(view,initialWidths[i]);
    else if (!existing) {
      // Vditor can replace an edited table node. Match its contents, or a single in-place replacement.
      let last = removed.find(v => v.table.textContent === table.textContent && v.widths);
      if (!last && added.length === 1 && removed.length === 1 && previous[i] === removed[0]) last = removed[0];
      if (last?.widths) setColumnWidths(view,last.widths);
    } else if (view.widths && view.widths.length !== table.rows[0]?.cells.length) setColumnWidths(view,null);
  }
  tableOrder = tables.map(table => tableViews.get(table));
  positionTables();
}
function resetTables(widths) {
  for (const view of tableViews.values()) disposeTableView(view);
  visibleTables.clear();
  // The full replacement is already accounted for. Do not measure every
  // table again in response to the editor's own setValue mutations.
  layoutObserver?.takeRecords();
  tableLayoutDirty = false;
  codeLayoutDirty = true;
  refreshTables(widths);
  scheduleEditorOverlays();
}
function scheduleTableLayout() {
  tableLayoutDirty = true;
  scheduleEditorOverlays();
}
function scheduleEditorOverlays() {
  if (tableFrame) return;
  tableFrame = requestAnimationFrame(() => {
    tableFrame = 0;
    const refresh = tableLayoutDirty;
    const writing = mode === "write" && !richHost.hidden;
    const refreshCode = refresh || codeLayoutDirty;
    if (writing) tableLayoutDirty = codeLayoutDirty = false;
    if (refresh && writing) refreshTables(); else positionTables();
    positionBlockTag();
    layoutCodeTools(refreshCode);
  });
}
function columnEdge(event) {
  const cell = event.target.closest?.("th,td");
  if (!cell) return null;
  const rect = cell.getBoundingClientRect();
  const index = rect.right-event.clientX <= 6 ? cell.cellIndex : event.clientX-rect.left <= 5 ? cell.cellIndex-1 : -1;
  return index < 0 ? null : {index,view:tableViews.get(cell.closest("table"))};
}
const codeBlockSelector = 'div[data-block]:is([data-type="code-block"],[data-type="html-block"])';
function initTables(editor) {
  // Skipped blocks can change height on entry without a scroll or resize.
  editor.addEventListener("contentvisibilityautostatechange",event => {
    if (event.skipped || richOwner !== current) return;
    scheduleEditorOverlays();
    scheduleScrollHighlight();
  },true);
  document.addEventListener("selectionchange",syncSelectedTable);
  document.addEventListener("focusin", e => {
    if (!editor.contains(e.target) && !e.target.closest(".vditor-panel,.table-controls")) setSelectedTable(null);
  });
  document.addEventListener("pointerdown", e => {
    if (!e.target.closest(".vditor-panel,.table-controls")) setSelectedTable(tableAt(e.target));
  },true);
  editor.addEventListener("pointermove", e => { if (!tableDrag) editor.classList.toggle("column-edge", !!columnEdge(e)); });
  editor.addEventListener("pointerleave", () => editor.classList.remove("column-edge"));
  editor.addEventListener("pointerdown", e => { const edge=columnEdge(e); if (edge) beginTableDrag(e,edge.view,edge.index); },true);
  editor.addEventListener("scroll", scheduleEditorOverlays, {passive:true});
  const special = 'table[data-block],' + codeBlockSelector;
  const hasSpecial = node => node.nodeType === Node.ELEMENT_NODE &&
    (node.matches(special) || node.querySelector(special));
  layoutObserver = new MutationObserver(records => {
    // Loading a new document ends in resetTables with all widths available.
    if (richOwner !== current) return;
    let refresh = false;
    for (const record of records) {
      const el = record.target.nodeType === Node.ELEMENT_NODE ? record.target : record.target.parentElement;
      if (el?.closest(".diagram-preview,.vditor-wysiwyg__preview")) continue;
      if (record.type === "childList" && record.addedNodes.length === 1 && !record.removedNodes.length &&
          record.addedNodes[0].matches?.(".diagram-preview")) continue;
      const block = el?.closest(special);
      if (block) {
        const view = tableViews.get(block);
        if (view) {
          view.demand = null;
          if (view.widths && view.widths.length !== block.rows[0]?.cells.length) setColumnWidths(view,null);
        } else if (block.matches(codeBlockSelector)) codeLayoutDirty = true;
        else refresh = true;
      } else if (!refresh && record.type === "childList") {
        refresh = Array.prototype.some.call(record.addedNodes,hasSpecial) ||
          Array.prototype.some.call(record.removedNodes,hasSpecial);
      }
    }
    if (refresh) scheduleTableLayout(); else scheduleEditorOverlays();
  });
  layoutObserver.observe(editor,{childList:true,characterData:true,subtree:true});
  // fittedColumnWidths compares the available width when each table enters.
  new ResizeObserver(scheduleEditorOverlays).observe(editor);
}
