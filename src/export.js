"use strict";

// Keep the Markdown source intact apart from the destinations of local images that need a new relative path.
function exportImageLinks(markdown, parser) {
  if (!markdown.includes("![")) return [];
  const env = {imageDefinitions:[]}, tokens = parser.parse(markdown, env);
  const state = new parser.inline.State(markdown, parser, env, []);
  const offsets = [0], found = new Map(), used = new Set();
  for (let pos = markdown.indexOf("\n"); pos >= 0; pos = markdown.indexOf("\n",pos+1)) offsets.push(pos+1);
  function destination(pos, limit, allowed) {
    while (pos < limit && /\s/.test(markdown[pos])) pos++;
    const parsed = parser.helpers.parseLinkDestination(markdown,pos,limit);
    if (!parsed.ok) return;
    const url = parser.normalizeLink(parsed.str);
    if (!allowed.has(url) || /^(?:[a-z][\w+.-]*:|[/\\#?])/i.test(url)) return;
    const angle = markdown[pos] === "<";
    const start = pos + (angle ? 1 : 0), end = parsed.pos - (angle ? 1 : 0);
    found.set(start,{start,end,url});
  }
  for (const token of tokens) {
    if (token.type !== "inline" || !token.map) continue;
    const urls = new Set(token.children.filter(t => t.type === "image").map(t => t.attrGet("src")));
    if (!urls.size) continue;
    for (const url of urls) used.add(url);
    const limit = offsets[token.map[1]] ?? markdown.length;
    state.posMax = limit;
    for (let i = offsets[token.map[0]]; i < limit; i++) {
      if (markdown[i] === "\\") { i++; continue; }
      if (markdown.charCodeAt(i) === 96) {
        state.pos = i; parser.inline.skipToken(state); i = state.pos-1; continue;
      }
      if (!markdown.startsWith("![",i)) continue;
      const close = parser.helpers.parseLinkLabel(state,i+1,false);
      if (close >= 0 && markdown[close+1] === "(") destination(close+2,limit,urls);
    }
  }
  state.posMax = markdown.length;
  for (const pos of env.imageDefinitions) {
    const close = parser.helpers.parseLinkLabel(state,pos,false);
    if (close < 0 || markdown[close+1] !== ":") continue;
    const key = parser.utils.normalizeReference(markdown.slice(pos+1,close));
    if (used.has(env.references?.[key]?.href)) destination(close+2,markdown.length,used);
  }
  return [...found.values()];
}

function documentFragment(html,base,tableWidths,reading=false) {
  const tpl = document.createElement("template");
  tpl.innerHTML = normalizeTaskMarkup(html,true);
  const content = tpl.content;
  content.querySelectorAll("script,style,link,meta,base,iframe,object,embed,form,button,textarea,select,svg,math,dialog,template,audio,video,source,track").forEach(el => el.remove());
  for (const el of content.querySelectorAll("*")) {
    if (el.tagName === "INPUT") {
      if (el.type !== "checkbox") { el.remove(); continue; }
      el.disabled = true;
    }
    const size = el.tagName === "SPAN" && noteFontSize(el.getAttribute("style"));
    for (const attr of Array.from(el.attributes)) {
      if (/^on/i.test(attr.name) || ["name","id","style","srcset","autofocus","contenteditable","tabindex","form","is","popover","accesskey","ping","target","download"].includes(attr.name)) el.removeAttribute(attr.name);
    }
    if (size) {
      el.dataset.noteFontSize = size;
      el.style.setProperty("--note-font-size",size+"pt");
    }
  }
  for (const image of content.querySelectorAll("img[src]")) {
    if (reading) { image.loading = "lazy"; image.decoding = "async"; }
    const raw = image.getAttribute("src");
    try {
      const url = new URL(raw,base);
      if (url.origin === location.origin || url.protocol === "data:") image.src = url.href;
      else image.replaceWith(image.alt);
    } catch (_) { image.replaceWith(image.alt); }
  }
  Array.from(content.querySelectorAll("table")).forEach((table,index) => {
    const widths = tableWidths[index];
    if (!widths?.length || widths.length !== table.rows[0]?.cells.length) return;
    const total = widths.reduce((sum,w) => sum+w,0), columns = document.createElement("colgroup");
    for (const w of widths) {
      const col = document.createElement("col"); col.style.width = (100*w/total)+"%"; columns.append(col);
    }
    table.prepend(columns);
  });
  return content;
}

async function renderDocumentExtras(content,base,note) {
  const formulas = content.querySelectorAll("div.language-math,span.language-math");
  if (formulas.length) {
    const engine = await formulaRenderer();
    for (const el of formulas) engine.render(el.textContent,el,{displayMode:el.tagName==="DIV",throwOnError:false,trust:false});
  }
  await renderPrintDiagrams(content,base,note);
}

async function preparePrintNote(note) {
  const editor = await getRich(), page = byId("print-note");
  const display = prepareWriting(note.text);
  const base = new URL(documentPath(note.folder,note.external),location.origin);
  const content = documentFragment(editor.vditor.lute.Md2HTML(display.markdown),base,display.widths);
  await renderDocumentExtras(content,base,note);
  page.replaceChildren(content);
  await Promise.all(Array.from(page.querySelectorAll("img"), img => img.decode().catch(() => img.replaceWith(img.alt))));
  page.getBoundingClientRect();
  await document.fonts.ready;
}

function saveNoteAs(key) {
  const selected = !!current && key === current.key;
  return transition(async () => {
    const note = selected ? current : fromFile(await request("open",{key}));
    const images = note.text.includes("![") ? exportImageLinks(note.text,await getSourceParser()) : [];
    const result = await request("saveAs",{key:note.key,folder:note.folder,title:note.title,
      version:note.version,text:note.external || !note.key ? note.text : null,external:note.external,images});
    if (!result) return;
    if (result.format === "pdf") {
      try {
        await preparePrintNote(note);
        await request("writePdf",{version:result.token});
      } catch (error) {
        await request("cancelPdf",{version:result.token});
        throw error;
      } finally { byId("print-note").replaceChildren(); }
    } else if (note.external) {
      if (result.version) {
        note.version = result.version; note.encoding = result.encoding;
        note.savedText = note.text;
        updateHeader(); status("saved","已保存");
      }
    } else {
      await reloadLibrary();
      if (!selected && result.key && result.key === current?.key)
        await selectDocument(fromFile(await request("open",{key:result.key})));
      else renderList();
    }
    notice("已另存为 "+(result.format === "pdf" ? "PDF" : "Markdown")+" 文档。");
  },false);
}
