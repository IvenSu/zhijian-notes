"use strict";

writingParser = markdownParser();

// Match the active editor's options for parsing and serialization.
function writingEngine({markdown,emoji,emojiPath,inlineDigit}) {
  const engine = self.Lute.New();
  engine.PutEmojis(emoji);
  engine.SetEmojiSite(emojiPath);
  engine.SetHeadingAnchor(false);
  engine.SetInlineMathAllowDigitAfterOpenMarker(inlineDigit);
  engine.SetAutoSpace(markdown.autoSpace);
  engine.SetCallout(markdown.callout);
  engine.SetInlineMath(markdown.inlineMath);
  engine.SetToC(markdown.toc);
  engine.SetFootnotes(markdown.footnotes);
  engine.SetFixTermTypo(markdown.fixTermTypo);
  engine.SetVditorCodeBlockPreview(markdown.codeBlockPreview);
  engine.SetVditorMathBlockPreview(markdown.mathBlockPreview);
  engine.SetSanitize(true);
  engine.SetChineseParagraphBeginningSpace(markdown.paragraphBeginningSpace);
  engine.SetRenderListStyle(markdown.listStyle);
  engine.SetLinkBase(markdown.linkBase);
  engine.SetLinkPrefix(markdown.linkPrefix);
  engine.SetMark(markdown.mark);
  engine.SetGFMAutoLink(markdown.gfmAutoLink);
  engine.SetSup(markdown.sup);
  engine.SetSub(markdown.sub);
  engine.SetVditorWYSIWYG(true);
  return engine;
}

// Use actual block boundaries, never line counts, to keep tables, math,
// fenced code, lists and quotes intact. References need a shared parse.
function* sourcePages(text) {
  if (text.length < 32768 || /^ {0,3}\[[^\]\n]+\]:/m.test(text)) {
    yield text;
    return;
  }
  const starts = [0];
  for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n",at+1)) starts.push(at+1);
  let start = 0;
  for (const token of markdownBlocks(text)) {
    if (token.level || !token.map || token.nesting < 0) continue;
    const at = starts[token.map[0]];
    if (at-start < 12288 || text.length-at < 2048 || token.type === "hr") continue;
    if (token.type === "table_open" && tableWidthMarker.test(text.slice(Math.max(0,at-1024),at))) continue;
    yield text.slice(start,at);
    start = at;
  }
  yield text.slice(start);
}

// Lute appends a dash for every duplicate heading. Limit that work to
// one block group at a time, and disambiguate its generated IDs across groups.
function writingPages(engine,markdown) {
  if (markdown.length < 32768 || /^\s*\[toc\]\s*$/im.test(markdown)) return [engine.Md2VditorDOM(markdown)];
  const parts = [], seen = new Map();
  for (const part of sourcePages(markdown)) {
    engine.SetYamlFrontMatter(!parts.length);
    const html = engine.Md2VditorDOM(part);
    parts.push(html.replace(/(<h[1-6]\b[^>]*?\bid=")(wysiwyg-[^"]*)"/g,(_,head,id) => {
      let index = seen.get(id) || 0;
      let unique = id;
      while (seen.has(unique)) unique = id + "-" + (++index);
      seen.set(id,index);
      seen.set(unique,0);
      return head + unique + '"';
    }));
  }
  engine.SetYamlFrontMatter(true);
  return parts;
}

let editorParser;
self.onmessage = ({data}) => {
  try {
    if (data.ready) { self.postMessage({ready:true}); return; }
    if (data.edit) {
      editorParser = writingEngine(data.edit);
      const display = prepareWriting(data.text);
      const pages = display.html === undefined ? writingPages(editorParser,display.markdown) : [display.html];
      // The host already owns the Markdown. Send independent groups of
      // complete blocks instead of copying both full strings back to it.
      self.postMessage({pages,widths:display.widths});
      return;
    }
    if (data.snapshot !== undefined) {
      self.postMessage({markdown:editorParser.VditorDOM2Md(data.snapshot).replace(/\u00a0/g," ")});
      return;
    }
    self.postMessage({error:true});
  } catch {
    self.postMessage({error:true});
  }
};
