// app/src/components/chart/pane/rowFitSig.js
//
// The header row's fit signature (ChartPane: the identity row's collision check, the one-row ladder's `isClipped`): what
// can change a row's width WITHOUT asking for a layout. Moved here from ChartPane.jsx (2026-12-11) unchanged in what it
// answers, with one change in what it costs:
// ⚡ (2026-12-11, the 8-linked-chart profile: `rowFitSig` serialised and hashed two rows' markup on every ladder read, 1.5 ms
// of each typed Enter's 107) THE MARKUP IS READ AGAIN ONLY WHEN THE ROW CHANGED. Each row is watched (a MutationObserver
// on its subtree: elements, text, attributes); a read finds no change since the last one and answers the same signature.
// ⛔ NEVER STALE IN THE SAME TASK: a mutation observer's records reach its callback only after the task, so a React commit
// that changed the row and the layout effect that reads it would see the old signature. Each read takes the observer's
// pending records first (`takeRecords`): any change at all, and the markup is read again. Without a MutationObserver the
// markup is read on every call, as before.

// ⚡ (2026-11-27, review of #2873) THE PAGE'S LAYOUT GENERATION: what can change a row's width with its content the same.
// A font that finished loading (document.fonts 'loadingdone'), and a style change of the page: an attribute on <html>
// (the theme, `data-theme`) or a stylesheet added or changed in <head> (a density or font-size rule). Each starts a new
// generation, so no fit measured before it is reused.
// ⚡⚡ (2026-12-13, the flip's forced layout: `isClipped` 10.9 ms of an 80 ms arrow flip at 4x CPU, rig v2p-20261214T0333Z)
// A <title> WRITE IS NOT A STYLE CHANGE. Since #5226 the Charts page names its symbol in the tab title (ChartsTitleSync),
// written on EVERY switch, and that text lives in <head>: each switch started a new generation, so the fit the hidden
// layer had read for this very row (and every fit remembered per chart, ChartPane `_ladderClips`) was thrown away, and the
// flip read the row's layout again inside its commit. A mutation in <head> starts a new generation only when it can lay
// something out: anything but a <title>'s or a <script>'s text, or a <title>, a <script> or a <link> that is not a
// stylesheet (the module preload a lazy chunk adds) coming or going. An attribute on <html> (the theme) always does.
let _fontGen = 0
let _styleGen = 0
try { globalThis.document?.fonts?.addEventListener?.('loadingdone', () => { _fontGen++ }) } catch { /* no font events */ }
const _tagOf = (n) => (n && n.nodeType === 1 ? String(n.tagName || '').toUpperCase() : '')
function _inertEl(n) {
  const tag = _tagOf(n)
  if (tag === 'TITLE' || tag === 'SCRIPT') return true
  return tag === 'LINK' && !/(^|\s)stylesheet(\s|$)/i.test((n.getAttribute && n.getAttribute('rel')) || '')
}
/** Can this mutation record (of <html>'s attributes, or of <head>'s subtree) change how anything on the page lays out? */
export function headMutationLaysOut(r) {
  if (!r || r.type === 'attributes') return true
  const t = r.target
  const host = t && t.nodeType === 1 ? t : t?.parentNode
  const ht = _tagOf(host)
  if (ht === 'TITLE' || ht === 'SCRIPT') return false   // the text inside a title or a script lays nothing out
  if (r.type !== 'childList') return true
  // an inert element, or a bare text / comment node directly under <head>
  const inert = (n) => _inertEl(n) || (ht === 'HEAD' && !!n && n.nodeType !== 1)
  for (const n of r.addedNodes || []) if (!inert(n)) return true
  for (const n of r.removedNodes || []) if (!inert(n)) return true
  return false
}
/** (rails, diagnostics) the page's layout generation now: a font load or a style change moves it. */
export function layoutGeneration() { return `${_fontGen}.${_styleGen}` }
try {
  const doc = globalThis.document
  if (typeof globalThis.MutationObserver === 'function' && doc?.documentElement) {
    const mo = new globalThis.MutationObserver((records) => { if (records.some(headMutationLaysOut)) _styleGen++ })
    mo.observe(doc.documentElement, { attributes: true })
    if (doc.head) mo.observe(doc.head, { childList: true, subtree: true, characterData: true })
  }
} catch { /* no observer: generation 0 */ }

/** FNV-1a, 32 bits, base 36. */
function _hash32(s) {
  let h = 0x811c9dc5
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) }
  return (h >>> 0).toString(36)
}
/** What can change a header row's width WITHOUT asking for a layout: its CONTENT (the row's markup: text, classes,
 *  inline styles, icons; serialised, not laid out) and the page's layout generation. ⚰️ It recorded sizes (text length,
 *  element count, class-name lengths) until the review of #2873: an equal-length change (NVDA -> MSFT, an equal-length
 *  class swap, another icon) reused a "fits" measured on other content and could leave the header clipped.
 *  ⭐ EVERY DIGIT READS AS 0 (delta review of #2873): the row holds live text (the day gain, the clock's seconds and its
 *  `data-beat`, one-row meta values) and ChartPane renders on every price tick; every live digit is tabular-nums, so a
 *  digit never changes a width, and a raw hash would force a layout per chart per tick. A sign, a separator or another
 *  length still changes the signature; the digits of a symbol or company label (not tabular) are covered by the raw
 *  `sym` and header label beside this in both signatures. */
const _rows = new WeakMap()   // row element -> { mo, body }: its observer and the markup part of its last signature
function _body(el) {
  const html = el.innerHTML.replace(/[0-9]/g, '0')
  return `${html.length}:${_hash32(html)}`
}
export function rowFitSig(el) {
  if (!el) return '-'
  let c = _rows.get(el)
  if (!c) {
    c = { mo: null, body: null }
    try {
      if (typeof globalThis.MutationObserver === 'function') {
        const mine = c
        mine.mo = new globalThis.MutationObserver(() => { mine.body = null })
        mine.mo.observe(el, { childList: true, subtree: true, characterData: true, attributes: true })
      }
    } catch { c.mo = null }
    _rows.set(el, c)
  } else if (c.mo) {
    let pending = 0
    try { pending = c.mo.takeRecords().length } catch { pending = 1 }
    if (pending) c.body = null
  }
  if (c.body == null || !c.mo) c.body = _body(el)
  return `${_fontGen}.${_styleGen}:${c.body}`
}
