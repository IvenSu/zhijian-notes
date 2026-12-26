"use strict";

// Keep the editable source in Lute's first pre. Never mount its duplicate HTML
// in the editor, where document styles or matching IDs would affect the UI.
function stripHtmlPreviews(html) {
  if (!html.includes('data-type="html-block"') && !html.includes('data-type="html-inline"')) return html;
  const tpl = document.createElement("template");
  tpl.innerHTML = html;
  for (const preview of tpl.content.querySelectorAll('div[data-type="html-block"] > .vditor-wysiwyg__preview'))
    preview.replaceChildren();
  // Lute represents some standalone elements (SVG, button, span, etc.) as
  // inline tag pairs. Keep mixed Markdown and custom font runs editable.
  for (const paragraph of tpl.content.querySelectorAll("p[data-block]")) {
    if (!paragraph.firstElementChild?.matches('code[data-type="html-inline"]') ||
        paragraph.querySelector(':scope > :not(code[data-type="html-inline"])')) continue;
    const literal = paragraph.textContent.replace(/\u200b/g,"").trim();
    if (!/^<(svg|button|span|a|kbd|mark|strong|b|i|em|u|s|sub|sup)\b[^>]*>[\s\S]*<\/\1>$/i.test(literal) ||
        /^<span\s+style="font-size:/i.test(literal)) continue;
    // Keep empty anchor tags in Lute's original inline format for round trips.
    if (/^<a\s[^>]*\b(?:id|name)\s*=[^>]*>\s*<\/a\s*>$/i.test(literal)) {
      paragraph.classList.add("md-anchor");
      continue;
    }
    const block = document.createElement("div");
    block.className = "vditor-wysiwyg__block";
    block.dataset.type = "html-block";
    block.dataset.block = "0";
    const code = document.createElement("code"), pre = document.createElement("pre");
    code.textContent = literal;
    pre.append(code);
    const preview = document.createElement("pre");
    preview.className = "vditor-wysiwyg__preview";
    preview.dataset.render = "2";
    block.append(pre,preview);
    paragraph.replaceWith(block);
  }
  return tpl.innerHTML;
}

// Expand local styles in cascade order in the preview copy only. Leave the
// surrounding document (including script text and body attributes) intact.
async function resolvePreviewStyles(source,note) {
  if (!note || !/<link\b/i.test(source)) return source;
  const tags = /<!--[\s\S]*?-->|<(script|style|textarea|title)\b[^>]*>[\s\S]*?<\/\1\s*>|<link\b(?:[^"'<>]|"[^"]*"|'[^']*')*>/gi;
  const tpl = document.createElement("template"), pending = new Map(), parts = [];
  let offset = 0;
  for (const match of source.matchAll(tags)) {
    if (!/^<link\b/i.test(match[0])) continue;
    tpl.innerHTML = match[0];
    const link = tpl.content.querySelector('link[rel~="stylesheet" i][href]:not([disabled])');
    if (!link) continue;
    let href;
    try { href = decodeURIComponent(link.getAttribute("href").trim().split(/[?#]/,1)[0]); }
    catch { continue; }
    if (!/\.css$/i.test(href) || /^[\\/]|[:\0]/.test(href)) continue;
    if (!pending.has(href)) {
      pending.set(href,request("previewStyle",{external:note.external,folder:note.folder,href}).catch(() => ""));
    }
    const media = link.getAttribute("media");
    parts.push(source.slice(offset,match.index),pending.get(href).then(css => {
      if (!css) return "";
      const style = document.createElement("style");
      if (media) style.media = media;
      style.textContent = css.replace(/<\/style/gi,"<\\/style");
      return style.outerHTML;
    }));
    offset = match.index + match[0].length;
  }
  if (!offset) return source;
  parts.push(source.slice(offset));
  return (await Promise.all(parts)).join("");
}

// Keep the browsing context outside the editable DOM and its undo snapshots.
function writingHtmlPreview(view,source) {
  if (!/<script\b|\bon[a-z]+\s*=/i.test(source)) return htmlPreview(source);
  const host = document.createElement("div");
  host.className = "html-visual";
  const frame = document.createElement("iframe");
  frame.setAttribute("sandbox","allow-scripts");
  frame.referrerPolicy = "no-referrer";
  frame.title = "HTML 交互预览";
  frame.loading = "lazy";
  frame.style.cssText = "display:block;width:100%;height:160px;max-height:78vh;border:0;background:white";
  frame.addEventListener("load",() => {
    if (!frame.isConnected) return;
    const {port1,port2} = new MessageChannel();
    view.port = port1;
    port1.onmessage = ({data}) => {
      if (!Number.isFinite(data) || data < 0 || !frame.isConnected) return;
      frame.style.height = Math.max(44,Math.min(4096,Math.ceil(data))) + "px";
    };
    // sandbox without allow-same-origin requires an opaque target origin.
    frame.contentWindow.postMessage(source,"*",[port2]);
  },{once:true});
  frame.src = "https://preview.invalid/frame.html";
  host.attachShadow({mode:"closed"}).append(frame);
  return host;
}

const previewTags = new Set(("div section main article header footer nav aside address h1 h2 h3 h4 h5 h6 p br hr " +
  "a span b strong em i s del ins u sub sup small code kbd mark abbr time q cite blockquote pre samp var wbr " +
  "table caption colgroup col thead tbody tfoot tr th td ul ol li dl dt dd figure figcaption img details summary " +
  "button label input textarea select option progress meter fieldset legend").split(" "));
const previewAttrs = new Set(("class id style title dir lang align valign width height bgcolor colspan rowspan " +
  "border cellpadding cellspacing span start reversed open alt type value max min checked selected placeholder " +
  "rows cols multiple").split(" "));

function htmlPreview(source, base = location.href) {
  const tpl = document.createElement("template");
  tpl.innerHTML = source;
  const host = document.createElement("div");
  host.className = "html-visual";
  const shadow = host.attachShadow({mode:"closed"});
  const body = document.createElement("body");
  const style = document.createElement("style");
  style.textContent = "body{margin:0;color:#273448;font:15px/1.6 'Segoe UI','Microsoft YaHei UI',sans-serif;" +
    "overflow-wrap:anywhere;white-space:normal}img{max-width:100%;height:auto}table{border-collapse:collapse}" +
    "td,th{border:1px solid #dce3ee;padding:5px 10px}th{background:#f1f4f9}pre{white-space:pre-wrap}" +
    "a{color:#345bb9;text-decoration:underline}body>:first-child{margin-top:0}body>:last-child{margin-bottom:0}";
  shadow.append(style,body);
  // Construct static nodes only. No script, handlers, forms, navigation or
  // embedded browsing contexts. Shadow content is absent from Markdown/undo.
  function append(parent, nodes) {
    for (const node of nodes) {
      if (node.nodeType === Node.TEXT_NODE) { parent.append(node.data); continue; }
      if (node.nodeType !== Node.ELEMENT_NODE) continue;
      const tag = node.localName;
      if (tag === "style") {
        const sheet = new CSSStyleSheet({media:node.getAttribute("media") || "all"});
        sheet.replaceSync(node.textContent.replace(/:root\b/g,"body"));
        shadow.adoptedStyleSheets.push(sheet);
        continue;
      }
      if (tag === "svg") {
        const image = document.createElement("img");
        image.src = "data:image/svg+xml;charset=utf-8," + encodeURIComponent(new XMLSerializer().serializeToString(node));
        parent.append(image);
        continue;
      }
      if (!previewTags.has(tag)) {
        if (!["script","title","iframe","object","template","noscript"].includes(tag)) append(parent,node.childNodes);
        continue;
      }
      const copy = document.createElement(tag);
      for (const {name,value} of node.attributes) if (previewAttrs.has(name) || name.startsWith("data-")) copy.setAttribute(name,value);
      if (tag === "img" && node.getAttribute("src")) {
        try {
          const url = new URL(node.getAttribute("src"),base);
          if (url.origin === location.origin || url.href.startsWith("data:image/")) copy.src = url.href;
        } catch { /* Leave the image's alt text visible. */ }
      }
      if (["button","input","select","textarea"].includes(tag)) copy.disabled = true;
      append(copy,node.childNodes);
      parent.append(copy);
    }
  }
  append(body,tpl.content.childNodes);
  if (!body.textContent.trim() && !body.querySelector("img,hr,table,input,textarea,select,progress,meter,[style],[class],[id]"))
    return null;
  return host;
}
