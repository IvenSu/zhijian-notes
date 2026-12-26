"use strict";

const diagramViews = new Map();
let mermaidAssets, mermaidSerial = 0;

function describeDiagram(source, language = "") {
  const text = source.replace(/\u200b/g,"").trim();
  if (!text) return null;
  language = language.toLowerCase();
  if (language === "html" || language === "htm") return {kind:"html",text};
  if (language === "mermaid") return {kind:"mermaid",text};
  if (language && !["text","txt","plaintext","plain"].includes(language)) return null;
  if (/^(?:flowchart|graph)[ \t]+(?:TB|TD|BT|LR|RL)(?=\s|;|$)/.test(text) &&
      /(?:-->|---|==>|-\.-?>)/.test(text)) return {kind:"mermaid",text};
  if (/^<!doctype\s+html\b/i.test(text) || /^<(html|body|main|section|article|div|table|details|svg)\b[^>]*>[\s\S]*<\/\1>$/i.test(text))
    return {kind:"html",text};
  if (!/[↓↑⬇⬆]/.test(text)) return null;
  const lines = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const directions = new Map([["↓","down"],["⬇","down"],["↑","up"],["⬆","up"]]);
  if (lines.length < 3 || !(lines.length % 2) ||
      !lines.every((line,index) => index % 2 ? directions.has(line) : !directions.has(line))) return null;
  return {kind:"chain",text,steps:lines.filter((_,index) => !(index % 2)),
    edges:lines.filter((_,index) => index % 2).map(line => directions.get(line))};
}

function chainFigure(diagram) {
  const list = document.createElement("ol");
  list.className = "diagram-chain";
  list.setAttribute("aria-label","流程图");
  diagram.steps.forEach((text,index) => {
    const step = document.createElement("li");
    const direction = diagram.edges[index-1];
    if (direction) {
      const edge = document.createElement("span");
      edge.className = "diagram-edge " + direction;
      edge.setAttribute("aria-label",direction === "up" ? "向上连接" : "向下连接");
      edge.setAttribute("role","img");
      step.append(edge);
    }
    const label = document.createElement("span");
    label.className = "diagram-node";
    label.textContent = text;
    step.append(label);
    list.append(step);
  });
  return list;
}

function mermaidRenderer() {
  if (!mermaidAssets) {
    const script = document.createElement("script");
    script.src = "/vditor/dist/js/mermaid/mermaid.min.js";
    mermaidAssets = loadElement(script).then(() => {
      const engine = window.mermaid;
      if (!engine?.render) throw new Error("无法启动 Mermaid 渲染器。");
      const fontFamily = '"Segoe UI","Microsoft YaHei UI","Microsoft YaHei",sans-serif';
      engine.initialize({
        startOnLoad:false, securityLevel:"strict", suppressErrorRendering:true, htmlLabels:false,
        theme:"base", fontFamily,
        themeVariables:{
          fontFamily,fontSize:"15px",primaryColor:"#edf3ff",primaryTextColor:"#263750",
          primaryBorderColor:"#9bafd7",lineColor:"#667fa8",secondaryColor:"#f1f5fa",
          clusterBkg:"#f7f9fd",clusterBorder:"#c5d2e7",edgeLabelBackground:"#fff"
        },
        flowchart:{htmlLabels:false,useMaxWidth:true,curve:"linear"}
      });
      return engine;
    }).catch(error => {
      script.remove();
      mermaidAssets = null;
      throw error;
    });
  }
  return mermaidAssets;
}

async function drawMermaid(diagram, inlineImage) {
  const engine = await mermaidRenderer();
  const stage = document.createElement("div");
  stage.className = "diagram-render-stage";
  document.body.append(stage);
  try {
    const {svg} = await engine.render("note-diagram-" + ++mermaidSerial,diagram.text,stage);
    const root = new DOMParser().parseFromString(svg,"image/svg+xml").documentElement;
    if (root.localName !== "svg") throw new Error("未生成图表。");
    const [, , width, height] = (root.getAttribute("viewBox") || "").trim().split(/[\s,]+/).map(Number);
    if (Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0) {
      root.setAttribute("width",String(Math.ceil(width)));
      root.setAttribute("height",String(Math.ceil(height)));
    }
    const graphic = new XMLSerializer().serializeToString(root);
    const image = document.createElement("img");
    image.alt = root.querySelector("title")?.textContent?.trim() || "Mermaid 图表";
    image.className = "diagram-image";
    // Keep the SVG in an image context so diagram links and scripts are inert.
    const url = inlineImage ? "" : URL.createObjectURL(new Blob([graphic],{type:"image/svg+xml"}));
    image.src = url || "data:image/svg+xml;charset=utf-8," + encodeURIComponent(graphic);
    return {image,url};
  } finally { stage.remove(); }
}

function disposeDiagram(block) {
  const currentView = diagramViews.get(block);
  clearTimeout(currentView?.retire);
  currentView?.resize?.disconnect();
  currentView?.port?.close();
  currentView?.panel.remove();
  if (currentView?.url) URL.revokeObjectURL(currentView.url);
  diagramViews.delete(block);
}

// A static HTML shadow tree can be much larger than its Markdown source.
// Preserve its last measured height, but never discard an interactive frame
// or a disclosure widget whose state belongs to the user.
function retireHtmlView(block) {
  const view = diagramViews.get(block);
  if (!view || view.diagram.kind !== "html") return;
  view.nearby = false;
  if (!view.recyclable || !view.height || view.retire) return;
  view.retire = setTimeout(() => {
    view.retire = 0;
    if (view.nearby || diagramViews.get(block) !== view || !block.isConnected ||
        view.panel.scrollTop || view.panel.scrollLeft || block.classList.contains("diagram-edit")) return;
    view.resize.disconnect();
    view.resize = null;
    view.panel.style.height = view.height+"px";
    view.panel.replaceChildren();
    view.started = view.recyclable = false;
  },1500);
}

function cleanupDiagrams(editor) {
  for (const block of diagramViews.keys()) {
    if (!editor.contains(block)) disposeDiagram(block);
  }
}

async function renderHtmlView(block,view) {
  try {
    const text = view.diagram.text;
    const source = /<link\b/i.test(text) ? await resolvePreviewStyles(text,current) : text;
    if (diagramViews.get(block) !== view || !block.isConnected) return;
    const visual = writingHtmlPreview(view,source);
    if (!visual) throw new Error();
    view.panel.append(visual);
    view.panel.style.height = "";
    view.recyclable = !/<(?:script|details)\b|\bon[a-z]+\s*=/i.test(source);
    view.resize = new ResizeObserver(([entry]) => {
      if (diagramViews.get(block) !== view) return;
      const height = entry.borderBoxSize?.[0]?.blockSize;
      if (height && view.recyclable) {
        view.height = height;
        if (!view.nearby) retireHtmlView(block);
      }
      scheduleEditorOverlays();
    });
    view.resize.observe(view.panel);
  } catch {
    if (diagramViews.get(block) !== view) return;
    block.classList.add("diagram-error");
    view.panel.textContent = "此 HTML 区块没有可显示的静态内容。";
  }
}

function layoutDiagram(block, code, language, editingCode) {
  const diagram = describeDiagram(code?.textContent || "",language);
  if (!diagram) {
    if (diagramViews.has(block)) disposeDiagram(block);
    block.querySelector(":scope > .diagram-preview")?.remove();
    block.classList.remove("diagram-block","diagram-error");
    return null;
  }

  block.classList.add("diagram-block");
  let view = diagramViews.get(block);
  if (view && (view.diagram.kind !== diagram.kind || view.diagram.text !== diagram.text)) {
    disposeDiagram(block);
    view = null;
  }
  if (!view) {
    if (editingCode) block.classList.add("diagram-edit");
    block.querySelector(":scope > .diagram-preview")?.remove();
    block.classList.remove("diagram-error");
    const panel = document.createElement("div");
    panel.className = "diagram-preview diagram-graph";
    panel.contentEditable = "false";
    panel.addEventListener("pointerdown",event => event.preventDefault());
    view = {diagram,panel,url:"",started:false};
    diagramViews.set(block,view);
  }
  if (!block.contains(view.panel)) block.append(view.panel);
  return diagram;
}

function startDiagram(block) {
  const view = diagramViews.get(block);
  if (!view || document.hidden || !block.isConnected) return;
  view.nearby = true;
  if (view.started) return;
  const {diagram} = view;
  view.started = true;
  if (diagram.kind === "html") {
    renderHtmlView(block,view);
  } else if (diagram.kind === "chain") {
    view.panel.append(chainFigure(diagram));
  } else {
    view.panel.textContent = "正在绘制图表…";
    drawMermaid(diagram,false).then(({image,url}) => {
      if (diagramViews.get(block) !== view || !block.isConnected) {
        URL.revokeObjectURL(url);
        return;
      }
      view.url = url;
      image.addEventListener("load",scheduleEditorOverlays,{once:true});
      view.panel.replaceChildren(image);
      scheduleEditorOverlays();
    }).catch(() => {
      if (diagramViews.get(block) !== view || !block.isConnected) return;
      block.classList.add("diagram-error");
      view.panel.textContent = "Mermaid 图表无法渲染，可编辑源码后重新预览。";
      scheduleEditorOverlays();
    });
  }
}

function toggleDiagramSource(block) {
  if (!block.isConnected || !diagramViews.has(block) || composing) return;
  if (block.classList.toggle("diagram-edit")) {
    writingBody().focus({preventScroll:true});
    const code = codeSource(block), selection = getSelection(), range = document.createRange();
    range.selectNodeContents(code);
    range.collapse(false);
    selection.removeAllRanges();
    selection.addRange(range);
  } else {
    readRich();
    const range = document.createRange();
    range.setStartBefore(block);
    range.collapse(true);
    const selection = getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  }
  documentFind.refresh();
  scheduleTableLayout();
}

async function renderPrintDiagrams(content,base,note) {
  const jobs = Array.from(content.querySelectorAll("pre > code, div.language-mermaid"), async code => {
    const pre = code.parentElement?.tagName === "PRE" ? code.parentElement : code;
    const language = Array.from(code.classList).find(name => name.startsWith("language-"))?.slice(9);
    const diagram = describeDiagram(code.textContent,language);
    if (!diagram) return;
    const figure = document.createElement("div");
    figure.className = "diagram-graph";
    try {
      if (diagram.kind === "html") {
        const visual = htmlPreview(await resolvePreviewStyles(diagram.text,note),base);
        if (visual) pre.replaceWith(visual);
        return;
      }
      figure.append(diagram.kind === "mermaid" ? (await drawMermaid(diagram,true)).image : chainFigure(diagram));
      pre.replaceWith(figure);
    } catch (_) {
      if (pre === code) {
        const fallback = document.createElement("pre");
        fallback.textContent = code.textContent;
        code.replaceWith(fallback);
      }
    }
  });
  await Promise.all(jobs);
}
