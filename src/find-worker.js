"use strict";

// Transfer UTF-16 boundaries, not a copy of every matched string. Capture
// offsets also let replacements use the original context of lookarounds.
function matchDocument({text,breaks,query,regex,sensitive}) {
  const pattern = regex ? query : query.replace(/[.*+?^$()|[\]\\]/g,"\\$&");
  const re = new RegExp(pattern,"gmu" + (sensitive ? "" : "i") + (regex ? "d" : ""));
  const bounds = [];
  let stride = 2, start = 0;
  function scan(end) {
    // matchAll advances over a Unicode code point for empty matches.
    for (const match of text.slice(start,end).matchAll(re)) {
      const at = start + match.index;
      bounds.push(at,at + match[0].length);
      if (regex) {
        stride = match.length * 2;
        for (let i = 1; i < match.length; i++) {
          const pair = match.indices[i];
          if (pair) bounds.push(start + pair[0],start + pair[1]);
          else bounds.push(0,0);
        }
      }
    }
    start = end + 1;
  }
  // Only source mode has editable Markdown separators between blocks.
  if (regex && breaks) for (const end of breaks) scan(end);
  scan(text.length);
  return {bounds:Uint32Array.from(bounds),stride};
}

self.onmessage = ({data}) => {
  try {
    const result = matchDocument(data);
    self.postMessage(result,[result.bounds.buffer]);
  } catch (error) {
    self.postMessage({error:error instanceof SyntaxError ? "正则表达式无效，请检查括号、转义符和量词。" : "匹配失败，请缩小查找范围。"});
  }
};
