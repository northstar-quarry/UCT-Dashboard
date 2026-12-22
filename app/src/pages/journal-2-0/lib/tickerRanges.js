/**
 * The `$TICKER` matcher, shared by the editor's chip (tickerChip.js), the one-time tips (notebookTips.js) and the
 * ticker suggestion.
 * ⛔ PURE, NO IMPORTS. notebookTips is on every page (Layout > RegistryToursGate > firstRun > notebookTips), so what this
 * file imports lands in the entry chunk. It was part of tickerChip.js until 2026-12-22, and that put ProseMirror and
 * @tiptap/core on the sign-in page. Rail: src/__tests__/entryExcludesEditor.test.js.
 */

/** Every `$SYM` in `text`. A sentence's closing period is not part of the symbol.
 *  ⛔ No lookbehind (iOS 16 is the floor, and it throws there): the "not after a word char or `$`" rule is a
 *  consumed prefix, `^` or one such char, and the `$` is found inside the match (the prefix is never a `$`). */
export function findTickerRanges(text) {
  const out = []
  for (const m of String(text || '').matchAll(/(?:^|[^\w$])\$([A-Z][A-Z.]{0,5})(?![\w$])/g)) {
    const symbol = m[1].replace(/\.+$/, '')
    const from = m.index + m[0].indexOf('$')
    out.push({ from, to: from + 1 + symbol.length, symbol })
  }
  return out
}
