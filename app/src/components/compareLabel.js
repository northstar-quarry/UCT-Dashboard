// The "+ Compare" door's visible label and accessible name, in ONE place (CompareSymbolSearch.jsx re-exports them;
// the lazy door's placeholder draws them before the search has loaded).
export const COMPARE_LABEL = '+ Compare'

/** The accessible name of the compare door for `sym`. */
export function compareAriaLabel(sym) {
  const s = sym == null ? '' : String(sym).trim()
  return s ? `Compare ${s} with another ticker` : 'Compare with another ticker'
}
