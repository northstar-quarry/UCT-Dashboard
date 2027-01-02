/**
 * ⭐⭐ IS A MODAL DIALOG ON SCREEN RIGHT NOW?
 *
 * The chart binds keys in two places that are deliberately NOT scoped to the
 * chart's own DOM: `StockChart`'s shortcut handler is on `document`, and
 * `ChartPane`'s type-to-search fires whenever the pane holds focus. Both guard on
 * "is the event target an input?" — which is the wrong question the moment a
 * DIALOG is open over the chart.
 *
 * ⚰️ MEASURED IN PRODUCTION 2026-08-10: with the New-formula builder open, text
 * typed at the dialog landed in the CHART'S TICKER BOX — a screenshot caught the
 * builder rendered on top and `SMA(CLOSE,` sitting in the symbol search behind
 * it. The dialog's own focus trap did not prevent it, because the leak does not
 * need focus to be inside the chart: a `document` listener fires wherever focus
 * is, and `SymbolSearch` deliberately RETURNS focus to the chart when its
 * dropdown closes. So the guard cannot live in the dialog — every keybinding that
 * is not scoped to the chart has to ask this question itself.
 *
 * ⛔ IT ASKS THE DOM, NOT A STORE. There is no single modal registry in this app —
 * `Sheet`, `IndicatorLibraryDialog`, `ChartSettingsModal` and the builder each
 * render their own panel — so a flag would need every one of them to opt in and
 * would be wrong for whichever one forgot. The rendered `role="dialog"` is the one
 * thing they already all have, and a dialog that stops rendering one has an
 * accessibility bug anyway.
 */

/**
 * Every selector that means "a modal is on screen".
 *
 * ⛔ (2026-12-09) `data-chart-keys-through` is the one opt-out: a read-only card a CLICK ON THE CHART opens (the
 * earnings card), with nothing in it to type into. A click on the chart is how a member arms type-to-search, so a card
 * that came up under that click held every key off: a ticker typed next, and its Enter, did nothing at all. Never put it
 * on a dialog that has an input, a form or a question in it.
 */
const MODAL_SELECTOR = '[role="dialog"]:not([data-chart-keys-through]),[aria-modal="true"],dialog[open]'

/**
 * True when a modal dialog is open.
 *
 * @param {Element|null} [target] the event target, when there is one. An event
 *   raised INSIDE the dialog is the dialog's own business and this still answers
 *   true — the point is only ever to keep the CHART from acting.
 */
export function isModalOpen(target = null) {
  if (typeof document === 'undefined') return false
  // A target inside a dialog is decisive on its own and costs one walk up.
  if (target && typeof target.closest === 'function' && target.closest(MODAL_SELECTOR)) {
    return true
  }
  if (_watch()) {
    // ⛔ NEVER STALE IN THE TASK: a dialog rendered earlier in this very task (a commit, then a key) has not reached the
    // observer's callback yet. Its pending records are taken here, first.
    try { const pending = _mo.takeRecords(); if (pending.length) _apply(pending) } catch { _forget() }
    if (_known !== null) return _known
    // the answer was forgotten (the observer stopped with it): watch again BEFORE asking, so no change is missed between
    if (_watch()) { _known = _ask(); return _known }
  }
  return _ask()
}

// ⚡ (2026-12-13, the typed switch's profile, rig v2p-20261214T0333Z: 2.3 ms of whole-document `querySelector` from the
// StockChart keydown of EVERY chart on the board, on every key) THE ANSWER IS KEPT WHILE NOTHING THAT COULD CHANGE IT
// HAPPENED. Still the DOM's answer (no dialog opts in to anything): one MutationObserver on the document watches for what
// can change it, and the page is asked again only then.
//   * no dialog open: only an ADDED element that is, or holds, one; or one of the selector's attributes set anywhere;
//   * a dialog open: any removal, or any of those attributes.
// Anything else (text, a row added to a list, a class) keeps the answer. A forgotten answer stops the observer until the
// next question asks the page (re-watching first), so nothing is recorded while no answer is kept.
const MODAL_ATTRS = ['role', 'aria-modal', 'open', 'data-chart-keys-through']
let _mo = null      // the observer; false: this page has none
let _root = null    // the root it watches (null: stopped)
let _known = null   // the kept answer (null: ask the page)
const _stats = { asked: 0 }

function _ask() { _stats.asked += 1; return !!document.querySelector(MODAL_SELECTOR) }

function _forget() {
  _known = null
  _root = null
  try { if (_mo) _mo.disconnect() } catch { /* already stopped */ }
}

function _apply(records) {
  for (const r of records) {
    if (_known === null) return
    if (r.type === 'attributes') { _forget(); return }
    if (_known === true) {
      if (r.removedNodes && r.removedNodes.length) { _forget(); return }
      continue
    }
    for (const n of r.addedNodes || []) {
      if (n.nodeType !== 1) continue
      let opens = true
      try { opens = n.matches(MODAL_SELECTOR) || !!n.querySelector(MODAL_SELECTOR) } catch { /* ask the page */ }
      if (opens) { _forget(); return }
    }
  }
}

/** Watching the document now (starting when it is not)? false: no observer here, every question asks the page. */
function _watch() {
  if (_mo === false) return false
  const root = document.documentElement
  if (!root) return false
  if (_root === root) return true
  if (!_mo) {
    if (typeof MutationObserver !== 'function') { _mo = false; return false }
    try { _mo = new MutationObserver(_apply) } catch { _mo = false; return false }
  }
  try {
    _mo.disconnect()
    _mo.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: MODAL_ATTRS })
  } catch { _mo = false; return false }
  _root = root
  _known = null
  return true
}

/** The windows on screen, by the question above; the page is read only when there is one. */
export function openDialogs() {
  return isModalOpen() ? [...document.querySelectorAll(MODAL_SELECTOR)] : []
}

/** (rails, diagnostics) how many times the page itself was asked. */
export function modalOpenStats() { return _stats }
/** Tests: forget the observer and the kept answer (the next question builds them again). */
export function __resetModalOpenForTests() { _forget(); _mo = null; _stats.asked = 0 }

export default isModalOpen
