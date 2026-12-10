// app/src/lib/reloadHolds.js — "a reload now would lose something": the one place the quiet reload asks (lib/quietReload.js).
//
// A page left open all week keeps the JS it loaded; the quiet reload applies a new build when nobody would notice. It
// must never cost a member work, so every piece of state a reload would lose says so HERE, in one of two ways:
//   • holdReload(reason) while the work is open; the returned release ends the hold (idempotent);
//   • addReloadCheck(fn): a predicate asked at the moment of the decision (`fn()` returns a reason string, or a falsy
//     value for "nothing open"). For state that already lives in a module store.
// A check that throws HOLDS (fail closed: a broken check must never let a reload through).
//
// ⛔ THE HAND LIST IS NOT THE GUARD (review of #4443, B1). A component nobody registered must not lose a member's typing
// either, so there is a GENERIC hold under the hand ones: `watchFieldInput` (installed by lib/buildWatch.js when the app
// shell mounts) records EVERY field that fires `input` or `change` (any input but a button or a hidden one, a textarea,
// a select, a contenteditable: re-review of #4443, a <select> or a checkbox changed alone was lost); each one holds the
// reload while it is still connected (a TEXT field also only while non-empty: emptied, there is nothing to lose),
// focused or not, until it is marked saved (`markFieldsSaved`,
// or the `useFieldsSaved` hook: an editor that autosaves says so), its form is submitted, it is emptied, or it leaves
// the page. A field the member cannot lose (a symbol search box) opts out with `data-reload-safe` on it or an ancestor.
//
// Tiny and dependency-free on purpose: editors import it statically; the quiet reload itself is a lazy chunk.

const _holds = new Map()          // token -> reason
const _checks = new Set()
let _next = 1

/** Hold every automatic reload while `reason` is open. Returns the release (call it once the work is saved or gone). */
export function holdReload(reason) {
  const token = _next++
  _holds.set(token, String(reason || 'unsaved work'))
  return () => { _holds.delete(token) }
}

/** Ask `fn` at every reload decision: a reason string holds the reload. Returns the unsubscribe. */
export function addReloadCheck(fn) {
  if (typeof fn !== 'function') return () => {}
  _checks.add(fn)
  return () => { _checks.delete(fn) }
}

// ── the generic hold: every field changed since it was last saved ──────────────────────────────────────────────────
const _typed = new Set()          // elements that received input or a change since their last save
const _watched = new Map()        // doc -> uninstall
/** Inputs whose value is TEXT: emptied, they hold nothing. */
const TEXT_TYPES = /^(text|search|email|url|tel|number|password|)$/
/** Inputs that are not a member's value at all. */
const NOT_FIELDS = /^(hidden|submit|button|reset|image)$/
const EDITABLE = '[contenteditable=""],[contenteditable="true"],[contenteditable="plaintext-only"]'

/** The field an input or change event belongs to (the outermost contenteditable host for rich text), or null; null too
 *  while it (or an ancestor) is marked `data-reload-safe`. */
export function fieldOf(t) {
  const f = _fieldEl(t)
  return f && !_safe(f) ? f : null
}

/** A field marked `data-reload-safe` (itself or an ancestor), read NOW: a mark can come and go with what the control
 *  holds (ScatterPanel marks its pick only while it is writable), and React applies it AFTER the event, so the mark
 *  is read when the hold is decided, never when the field is recorded. A mark that cannot be read is no mark. */
function _safe(f) {
  try { return !!f.closest?.('[data-reload-safe]') } catch { return false }
}

function _fieldEl(t) {
  if (!t || t.nodeType !== 1) return null
  const tag = String(t.tagName || '').toUpperCase()
  let f = null
  if (tag === 'TEXTAREA' || tag === 'SELECT') f = t
  else if (tag === 'INPUT') f = NOT_FIELDS.test(String(t.type || '').toLowerCase()) ? null : t
  else {
    let h = t.closest?.(EDITABLE) || null
    while (h && h.parentElement?.closest?.(EDITABLE)) h = h.parentElement.closest(EDITABLE)
    f = h
  }
  return f || null
}

/** A field whose value is text (a text input, a textarea, rich text): only these stop holding when emptied. */
function _isText(el) {
  const tag = String(el.tagName || '').toUpperCase()
  if (tag === 'TEXTAREA') return true
  if (tag === 'INPUT') return TEXT_TYPES.test(String(el.type || '').toLowerCase())
  return tag !== 'SELECT'
}

function _text(el) {
  const tag = String(el.tagName || '').toUpperCase()
  return String((tag === 'TEXTAREA' || tag === 'INPUT') ? (el.value ?? '') : (el.textContent ?? '')).trim()
}

/** Record every field that receives input in `doc` from now on (idempotent per document). Returns the uninstall. */
export function watchFieldInput(doc = typeof document !== 'undefined' ? document : null) {
  if (!doc) return () => {}
  if (_watched.has(doc)) return _watched.get(doc)
  // every field is recorded, a marked one too: whether it is safe is read at decision time (typedFieldHolds)
  const onInput = (e) => { const f = _fieldEl(e.target); if (f) _typed.add(f) }
  const onSubmit = (e) => { markFieldsSaved(e.target) }
  doc.addEventListener('input', onInput, true)
  doc.addEventListener('change', onInput, true)
  doc.addEventListener('submit', onSubmit, true)
  const off = () => {
    doc.removeEventListener('input', onInput, true)
    doc.removeEventListener('change', onInput, true)
    doc.removeEventListener('submit', onSubmit, true)
    _watched.delete(doc)
  }
  _watched.set(doc, off)
  return off
}

/** The fields inside `root` (or `root` itself) are saved: they stop holding until they are typed into again. */
export function markFieldsSaved(root) {
  if (!root) return
  for (const f of [..._typed]) {
    try { if (f === root || root.contains?.(f)) _typed.delete(f) } catch { /* gone */ }
  }
}

/** What the generic hold says now: a reason while any changed field is connected (a text one: and non-empty). */
export function typedFieldHolds() {
  let n = 0
  for (const f of [..._typed]) {
    try {
      if (!f.isConnected || (_isText(f) && !_text(f))) { _typed.delete(f); continue }
      if (_safe(f)) continue                                   // marked NOW: kept (a mark removed later holds again)
      n++
    } catch {
      n++                                                      // a field that cannot be read holds (fail closed)
    }
  }
  return n ? [`a field changed and not yet saved (${n} field${n === 1 ? '' : 's'})`] : []
}

/** Every reason a reload must wait right now (empty: nothing would be lost by the registered sources). Never throws. */
export function reloadHolds() {
  const out = [..._holds.values(), ...typedFieldHolds()]
  for (const fn of _checks) {
    try {
      const r = fn()
      if (r) out.push(typeof r === 'string' ? r : 'unsaved work')
    } catch {
      out.push('a check that failed')
    }
  }
  return out
}

/** Tests only. */
export function __resetReloadHoldsForTests() { _holds.clear(); _checks.clear(); _typed.clear(); for (const off of [..._watched.values()]) off() }
