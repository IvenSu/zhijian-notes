"use strict";

const codeLanguages = new Map(Object.entries({
  "":"Plain Text", bash:"Bash", c:"C", cmake:"CMake", coffeescript:"CoffeeScript", cpp:"C++",
  csharp:"C#", css:"CSS", diff:"Diff", dockerfile:"Dockerfile", go:"Go", html:"HTML", java:"Java",
  javascript:"JavaScript", json:"JSON", jsx:"JSX", kotlin:"Kotlin", latex:"LaTeX", lua:"Lua",
  markdown:"Markdown", mermaid:"Mermaid", php:"PHP", powershell:"PowerShell", python:"Python", r:"R", ruby:"Ruby",
  rust:"Rust", scala:"Scala", shell:"Shell", sql:"SQL", swift:"Swift", toml:"TOML", tsx:"TSX",
  typescript:"TypeScript", xml:"XML", yaml:"YAML"
}));
const languageAliases = {js:"javascript",ts:"typescript",py:"python",sh:"bash","c++":"cpp","c#":"csharp",cs:"csharp",md:"markdown",ps1:"powershell",yml:"yaml",text:"",plaintext:""};
const codeBars = new Map();
let languageBlock = null, mathAssets = null;
let codeOwner = null, codeBlocks = [], highlighterLoad = null;
const paintCache = new WeakMap();
const tokenColor = {keyword:"keyword", meta:"keyword", selector:"keyword", tag:"keyword", string:"string",
  regexp:"string", attr:"name", attribute:"name", title:"name", number:"number", literal:"number", comment:"comment"};
const colorNames = [...new Set(Object.values(tokenColor))];

function loadHighlighter() {
  if (!highlighterLoad) {
    const script = document.createElement("script");
    script.src = "/vditor/dist/js/highlight.js/highlight.min.js";
    highlighterLoad = loadElement(script).then(scheduleTableLayout).catch(()=>{});
  }
  return highlighterLoad;
}

function codePaint(source, language) {
  const text = source?.firstChild;
  if (!language || !text || text.nodeType !== Node.TEXT_NODE || source.childNodes.length !== 1 || text.length > 50000) return [];
  if (!window.hljs) {
    loadHighlighter();
    return [];
  }
  if (!hljs.getLanguage(language)) return [];
  const cached = paintCache.get(text);
  if (cached?.value === text.data && cached.language === language) return cached.ranges;
  const template = document.createElement("template");
  template.innerHTML = hljs.highlight(text.data,{language,ignoreIllegals:true}).value;
  const walker = document.createTreeWalker(template.content,NodeFilter.SHOW_TEXT), ranges = [];
  for (let node=walker.nextNode(), start=0; node; node=walker.nextNode()) {
    const end=start+node.length, token=node.parentElement?.closest('span[class*="hljs-"]');
    const kind=tokenColor[token?.className.match(/\bhljs-([\w]+)/)?.[1]];
    if (kind && end<=text.length) {
      const range=new Range(); range.setStart(text,start); range.setEnd(text,end); ranges.push([kind,range]);
    }
    start=end;
  }
  paintCache.set(text,{value:text.data,language,ranges});
  return ranges;
}

function codeSource(block) { return block.querySelector(":scope > pre:first-child > code"); }
function codeLanguage(source) {
  const token = Array.from(source?.classList || []).find(c => c.startsWith("language-"));
  return token ? token.slice(9) : "";
}
function labelForLanguage(raw) { return codeLanguages.get(languageAliases[raw] ?? raw) ?? raw; }
function closeLanguages() {
  byId("code-languages").hidden = true;
  codeBars.get(languageBlock)?.firstElementChild.setAttribute("aria-expanded","false");
  languageBlock = null;
}
function openLanguages(block, trigger) {
  if (languageBlock === block) { closeLanguages(); return; }
  closeLanguages();
  languageBlock = block;
  const menu = byId("code-languages"), search = byId("code-search"), choices = byId("language-options");
  search.value = "";
  const old = codeLanguage(codeSource(block));
  function choose(lang) {
    closeLanguages();
    if (!block.isConnected || editingLocked || composing) return;
    const code = codeSource(block);
    if (old !== lang) {
      rich.vditor.undo.addToUndoStack(rich.vditor);
      if (old) code.classList.remove("language-"+old);
      if (lang) code.classList.add("language-"+lang);
      block.classList.toggle("diagram-edit",lang === "mermaid" && !code.textContent.trim());
      finishBlockEdit(block);
    }
    trigger.firstElementChild.textContent = labelForLanguage(lang);
  }
  function filter() {
    const query = search.value.trim().toLowerCase();
    const matches = [...codeLanguages].filter(([key,name]) => (key+" "+name).toLowerCase().includes(query) || languageAliases[query] === key);
    if (old && !codeLanguages.has(old) && old.toLowerCase().includes(query)) matches.unshift([old,old]);
    if (!matches.length && /^[a-z0-9][\w.+#-]*$/i.test(query)) matches.push([query,query]);
    choices.replaceChildren();
    for (const [key,name] of matches) {
      const b = document.createElement("button");
      b.textContent = name; b.setAttribute("role","menuitemradio");
      b.setAttribute("aria-checked", String(key === old || key === languageAliases[old]));
      b.onclick = () => choose(key); choices.append(b);
    }
    if (!matches.length) { const empty=document.createElement("p"); empty.className="list-empty"; empty.textContent="没有匹配的语言"; choices.append(empty); }
    placePopup(menu,trigger);
  }
  search.oninput = filter;
  menu.onkeydown = e => {
    if (e.isComposing) return;
    const buttons = [...choices.querySelectorAll("button")], i=buttons.indexOf(document.activeElement);
    if (e.key === "Escape") { e.preventDefault(); closeLanguages(); trigger.focus(); }
    else if (buttons.length && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
      e.preventDefault();
      buttons[i<0 ? (e.key==="ArrowDown"?0:buttons.length-1) : (i+(e.key==="ArrowDown"?1:-1)+buttons.length)%buttons.length].focus();
    } else if (e.key === "Enter" && document.activeElement===search && buttons.length) {
      e.preventDefault(); buttons[0].click();
    }
  };
  trigger.setAttribute("aria-expanded","true"); filter(); search.focus();
}
function makeCodeBar(block) {
  const bar=document.createElement("div"); bar.className="code-toolbar";
  const language=document.createElement("button"), label=document.createElement("span");
  language.className="code-language"; language.title="设置代码语言";
  language.setAttribute("aria-haspopup","menu"); language.setAttribute("aria-expanded","false");
  language.append(label,icon("chevron")); language.onclick=()=>openLanguages(block,language); bar.append(language);
  const diagramButton = document.createElement("button"), diagramLabel = document.createElement("span");
  diagramButton.className = "diagram-action";
  diagramButton.append(icon("edit"),diagramLabel);
  diagramButton.onclick = () => { if (!editingLocked) toggleDiagramSource(block); };
  diagramButton.hidden = true;
  bar.append(diagramButton);
  for (const [glyph,title,action] of [
    ["wrap","自动换行",button=>{
      const wrap=block.classList.toggle("code-wrap"); button.setAttribute("aria-pressed",String(wrap)); scheduleTableLayout();
    }],
    ["copy","复制代码",()=>copyWritingText(codeSource(block).textContent.replace(/\n$/,""))],
    ["delete","删除代码块",()=>editBlock(block,"delete")]
  ]) {
    const button=document.createElement("button"); button.title=title; button.setAttribute("aria-label",title);
    button.dataset.codeAction = glyph;
    if (glyph==="wrap") button.setAttribute("aria-pressed",String(block.classList.contains("code-wrap")));
    button.append(icon(glyph)); button.onclick=()=>{ if (!editingLocked) action(button); }; bar.append(button);
  }
  bar.onmousedown=e=>e.preventDefault();
  byId("code-layer").append(bar); codeBars.set(block,bar);
  return bar;
}
function refreshCodeBlocks(body) {
  cleanupDiagrams(body);
  for (const [block,bar] of codeBars) if (!body.contains(block)) { bar.remove(); codeBars.delete(block); }
  const blocks = body.querySelectorAll(codeBlockSelector);
  const caret = getSelection().focusNode;
  const sameDocument = codeOwner === current;
  codeBlocks = Array.from(blocks,(block,i) => {
    const old = codeBlocks[i]?.block;
    if (sameDocument && blocks.length === codeBlocks.length && old && !old.isConnected) {
      for (const state of ["code-wrap","diagram-edit"])
        if (old.classList.contains(state)) block.classList.add(state);
    }
    const source = codeSource(block);
    const language = block.dataset.type === "html-block" ? "html" : codeLanguage(source);
    const diagram = layoutDiagram(block,source,language,sameDocument && !!source?.contains(caret));
    if (old === block) return Object.assign(codeBlocks[i],{source,language,diagram});
    return {block,source,language,diagram};
  });
  codeOwner = current;
}
let visibleCode = new Map();
function layoutCodeTools(refresh) {
  const layer=byId("code-layer");
  if (!rich || richHost.hidden || mode!=="write") { layer.hidden=true; closeLanguages(); return; }
  const body=writingBody(), bounds=body.getBoundingClientRect();
  if (refresh || codeOwner !== current) refreshCodeBlocks(body);
  layer.hidden=false;
  Object.assign(layer.style,{left:bounds.left+"px",top:bounds.top+"px",width:bounds.width+"px",height:bounds.height+"px"});
  const paints = window.CSS?.highlights && window.Highlight ? new Map(colorNames.map(name=>[name,new Highlight()])) : null;
  // Mount interactive frames and graphs only as they approach the viewport.
  // Keep mounted frames alive across scrolls to preserve user interactions.
  const nearby = {top:bounds.top-240,bottom:bounds.bottom+240};
  visibleCode = visibleBlocks(codeBlocks,nearby,item=>item.block,visibleCode,({block,source})=>{
    if (body.classList.contains("virtual-writing")) retireHtmlView(block);
    if (languageBlock === block) closeLanguages();
    codeBars.get(block)?.remove();
    codeBars.delete(block);
    if (source?.firstChild) paintCache.delete(source.firstChild);
  });
  for (const [{block,source,language,diagram},rect] of visibleCode) {
    const showingCode = !diagram || block.matches(".diagram-edit,.diagram-error");
    if (!showingCode) startDiagram(block);
    if (showingCode && paints && rect.bottom>=bounds.top && rect.top<=bounds.bottom) {
      for (const [kind,range] of codePaint(source,languageAliases[language] ?? language)) paints.get(kind).add(range);
    }
    const shown=rect.width>0 && rect.top>=bounds.top-5 && rect.top<bounds.bottom-24;
    let bar=codeBars.get(block);
    if (!shown) { if (bar) bar.hidden=true; continue; }
    if (!bar) bar=makeCodeBar(block);
    bar.hidden=false;
    Object.assign(bar.style,{left:rect.left-bounds.left+"px",top:rect.top-bounds.top+"px",width:rect.width+"px"});
    const rawHtml = block.dataset.type === "html-block";
    bar.firstElementChild.disabled = rawHtml;
    bar.firstElementChild.title = rawHtml ? "HTML 区块" : "设置代码语言";
    bar.firstElementChild.firstElementChild.textContent = diagram?.kind === "chain" ? "流程图" :
      diagram?.kind === "html" ? "HTML" : diagram ? "Mermaid" : labelForLanguage(language);
    const diagramButton = bar.querySelector(".diagram-action");
    diagramButton.hidden = !diagram;
    if (diagram) {
      const editing = block.classList.contains("diagram-edit");
      const label = diagram.kind === "html" ? (editing ? "预览界面" : "编辑 HTML") : (editing ? "预览图" : "编辑图");
      diagramButton.querySelector("span").textContent = diagramButton.title = label;
    }
    bar.querySelector('[data-code-action="wrap"]').hidden = !showingCode;
  }
  if (paints) for (const [kind,group] of paints) {
    if (group.size) CSS.highlights.set("note-code-"+kind,group); else CSS.highlights.delete("note-code-"+kind);
  }
  if (languageBlock) {
    const bar=codeBars.get(languageBlock);
    if (!bar || bar.hidden) closeLanguages(); else placePopup(byId("code-languages"),bar.firstElementChild);
  }
}
document.addEventListener("pointerdown",e=>{
  if (languageBlock && !e.target.closest("#code-languages,.code-language")) closeLanguages();
});
document.addEventListener("focusin",e=>{
  if (languageBlock && !e.target.closest("#code-languages,.code-language")) closeLanguages();
});

async function formulaRenderer() {
  if (!mathAssets) {
    const base="/vditor/dist/js/katex/";
    function script(file,id) {
      if (byId(id)) return Promise.resolve();
      const el=document.createElement("script"); el.src=base+file;
      return loadElement(el).then(()=>{ if (byId(id)) el.remove(); else el.id=id; });
    }
    const css=document.createElement("link");
    css.rel="stylesheet"; css.href=base+"katex.min.css"; css.id="vditorKatexStyle";
    const style=byId(css.id) ? Promise.resolve() : loadElement(css);
    const engine=window.katex ? Promise.resolve() : script("katex.min.js","vditorKatexScript");
    mathAssets=Promise.all([style,engine.then(()=>script("mhchem.min.js","vditorKatexChemScript"))])
      .catch(error=>{ if (!css.sheet) css.remove(); mathAssets=null; throw error; });
  }
  await mathAssets;
  return window.katex;
}

async function openFormula() {
  if (editingLocked || composing || mode!=="write") return;
  const body=writingBody(), owner=current, selection=getSelection();
  let range=selection.rangeCount && body.contains(selection.getRangeAt(0).commonAncestorContainer) ?
    selection.getRangeAt(0).cloneRange() : rich.vditor.wysiwyg.range?.cloneRange();
  if (!range || !body.contains(range.commonAncestorContainer)) {
    range=document.createRange(); range.selectNodeContents(body.lastElementChild || body); range.collapse(false);
  }
  const block=writingBlock(range.startContainer);
  const existing=block?.matches('[data-type="math-block"]') ? block : null;
  const dialog=byId("formula-dialog"), input=byId("formula-input"), preview=byId("formula-preview");
  if (dialog.open) return;
  input.value=existing ? blockContent(existing,"formula") : range.toString();
  const apply=byId("formula-apply"), form=byId("formula-form");
  apply.textContent=existing?"更新":"插入";
  apply.disabled=true; form.onsubmit=e=>e.preventDefault();
  preview.hidden=true; preview.replaceChildren(); input.setCustomValidity("");
  function restore() {
    body.focus({preventScroll:true});
    if (range.startContainer.isConnected) { selection.removeAllRanges(); selection.addRange(range); }
  }
  byId("formula-cancel").onclick=()=>{ dialog.close(); restore(); };
  dialog.oncancel=e=>{ e.preventDefault(); dialog.close(); restore(); };
  dialog.showModal(); input.focus();
  let engine;
  try { engine=await formulaRenderer(); } catch (error) { dialog.close(); notice(error.message,true); return; }
  if (!dialog.open || owner!==current) return;
  function render() {
    const tex=input.value.trim(); preview.hidden=!tex; input.setCustomValidity("");
    if (!tex) { preview.replaceChildren(); return; }
    try { engine.render(tex,preview,{displayMode:true,throwOnError:true,trust:false}); }
    catch (error) { preview.textContent=error.message; input.setCustomValidity("请检查公式语法。"); }
  }
  input.oninput=render; render(); apply.disabled=false;
  form.onsubmit=e=>{
    e.preventDefault();
    const tex=input.value.trim();
    if (!tex || existing && !existing.isConnected || current!==owner) return;
    dialog.close(); restore();
    const md="$$\n"+tex+"\n$$";
    if (existing || block?.matches("table,div[data-type=code-block]")) {
      const template=document.createElement("template"); template.innerHTML=rich.vditor.lute.Md2VditorDOM(md);
      const formula=template.content.firstElementChild;
      if (!formula?.matches('[data-type="math-block"]')) return;
      rich.vditor.undo.addToUndoStack(rich.vditor);
      if (existing) existing.replaceWith(formula); else block.after(formula);
      const output=formula.querySelector(".vditor-wysiwyg__preview .language-math");
      if (output) { engine.render(tex,output,{displayMode:true,trust:false}); output.dataset.math=tex; }
      let next=formula.nextElementSibling;
      if (!next) { next=emptyParagraph(); formula.after(next); }
      finishBlockEdit(next);
    } else {
      rich.insertMD(md);
      for (const output of body.querySelectorAll('div[data-type="math-block"] > .vditor-wysiwyg__preview > .language-math:not([data-math])')) {
        const source=output.textContent;
        engine.render(source,output,{displayMode:true,throwOnError:false,trust:false});
        output.dataset.math=source;
      }
      readRich();
    }
  };
}
