// app/src/components/chart/engine/labelText.js
//
// ─── SLICE 2 — A SHORT LABEL IS A DISPLAY, NEVER THE NAME ────────────────────
//
// The Formula Builder stores a user definition's `meta.shortName` as
// `chipName(meta.name)` — a 12-character, word-boundary cut made for the old
// fixed-width chip. The NAME (`meta.name`) is always stored whole. Where a
// surface now has room (or truncates visually, with the full name in its title),
// it should show the name, not the cut. `isChipCut` recognises exactly that cut
// so a display can undo it without any stored document changing.
//
// Engine-neutral on purpose: the builder (which writes the cut) and the legend
// (which displays it) both import from here.

export const CHIP_NAME_MAX = 12

/** A chip-sized name: at most `CHIP_NAME_MAX`, cut at a word boundary when there
 *  is a usable one, and never left with a trailing space.
 *
 *  ⚰️ `trimmed.slice(0, 12)` ALONE PRODUCED "Above 50 on  settings". Measured in
 *  production 2026-08-11: saving "Above 50 on volume" gave a chip reading
 *  "Above 50 on " — cut mid-word, trailing space intact — and the controls built
 *  from it read `Hide Above 50 on ` and `Above 50 on  settings`, double space and
 *  all. The cap itself is real (the chip strip is narrow); the ragged edge was not.
 */
export function chipName(name) {
  // ⭐ P3S — a cut never ENDS on a separator: "RSI 28 · RSI 28 > 70" cut at its
  // word boundary was "RSI 28 ·", which read back as "RSI 28 · — a number on every
  // bar". The separator a derived name joins its parts with is not a word.
  const cut = legacyChipName(name)
  return cut.replace(TRAILING_SEPARATORS, '').trim() || cut
}

/** A run of separators (and the spaces around them) at the end of a cut. */
const TRAILING_SEPARATORS = /[\s·•|/,;:\-–—]+$/u

/** The cut every document saved before P3S carries: the word-boundary cut with
 *  no separator trim. Kept so `isChipCut` still recognises those stored labels. */
function legacyChipName(name) {
  const trimmed = String(name || '').trim()
  if (trimmed.length <= CHIP_NAME_MAX) return trimmed
  const cut = trimmed.slice(0, CHIP_NAME_MAX)
  const lastSpace = cut.lastIndexOf(' ')
  // Only prefer the word boundary when it leaves something worth reading —
  // "Above" beats "Above 50 on", but a single stub is worse than a clean cut.
  const out = lastSpace >= Math.ceil(CHIP_NAME_MAX / 2) ? cut.slice(0, lastSpace) : cut
  return out.trim()
}

/** True when `label` is exactly the builder's chip cut of a LONGER `name` --
 *  today's cut, or the pre-P3S one a stored document may still carry. */
export function isChipCut(name, label) {
  if (typeof name !== 'string' || typeof label !== 'string') return false
  const full = name.trim()
  return full.length > CHIP_NAME_MAX && label !== full
    && (chipName(full) === label || legacyChipName(full) === label
      || (full.length > JS_SHORT_NAME_CUT && label === full.slice(0, JS_SHORT_NAME_CUT)))
}

/** ⭐⭐ (2026-12-13, set d multi_timeframe-D005 / session_seasonal-D005) the JavaScript lane stored `meta.shortName` as the
 *  name's first 20 characters, mid-word ("Daily floor pivot + " of "Daily floor pivot + 15m 9 EMA"), and the legend
 *  showed that cut. A document saved before it stores `chipName` carries it, so it is recognised as a cut too. */
export const JS_SHORT_NAME_CUT = 20

/** The label to display for a user definition: the whole name where the stored
 *  short label is only the chip cut of it; otherwise the label unchanged. */
export function untruncatedLabel(def, label) {
  const name = def && def.meta && def.meta.name
  return isChipCut(name, label) ? String(name).trim() : label
}

/**
 * ⭐⭐ (2026-12-12, fix lane U: "RSI 14 · (RSI 14 minus 30) divided by 40") IS THIS OUTPUT A COLUMN UCT MADE TO COLOUR
 * SOMETHING? A rule's hidden column (`<line>_cs`, `<line>_c`, `<line>_fc`, `candles_cs`, `background_cs`), read by the
 * line, the cloud or the paint it colours. It means nothing to a member, so it is in no name, no alert list and no
 * picker. ⛔ A yes/no the member asked for ("Squeeze on") is not one, even when it only colours: it has a name of theirs.
 */
export function isInternalColumn(def, plot) {
  if (!def || !plot || plot.hidden !== true || typeof plot.key !== 'string') return false
  const mode = `column:${plot.key}`
  const plots = Array.isArray(def.plots) ? def.plots : []
  return plots.some((p) => p && ((p.colorMode === mode && (plot.key === `${p.key}_cs` || plot.key === `${p.key}_c`))
    || (p.fill && p.fill.colorMode === mode && plot.key === `${p.key}_fc`)))
    || ((plot.key === 'candles_cs' || plot.key === 'background_cs')
      && (Array.isArray(def.paints) ? def.paints : []).some((p) => p && p.colorMode === mode))
}

/** The indicator's name without the part an internal column left in it (names made from the formula counted a colour
 *  scale's column as a second output until 2026-12-12). Display only, as `shownPlotLabel` is. */
export function shownIndicatorName(def, name) {
  if (typeof name !== 'string' || !name.includes(' · ')) return name
  const more = / \+(\d+)$/.exec(name)
  const parts = (more ? name.slice(0, more.index) : name).split(' · ')
  const internal = new Set((Array.isArray(def && def.plots) ? def.plots : []).filter((p) => isInternalColumn(def, p)).map((p) => p.label))
  const kept = parts.filter((t, i) => i === 0 || !internal.has(t))
  return kept.length === parts.length ? name : kept.join(' · ') + (more ? more[0] : '')
}

/** Pine-translated maths by any door (`definitionSemantics.isPineImport`, restated: this file stays import-free). */
const fromPine = (meta) => !!meta && (meta.recurrenceOrigin === 'pine'
  || String((meta.importedFrom && meta.importedFrom.dialect) || '').toLowerCase() === 'pine')

/**
 * ⭐⭐ (2026-12-12, fix lane U: "RSI with", "Ease of", "ATR Extensio") THE LABEL TO SHOW FOR ONE OUTPUT, everywhere a
 * member reads it: settings, stat pickers, the conversation, the door's own sentences.
 *
 * ⛔ DISPLAY ONLY. The first output of a formula indicator is STORED with the chip cut of the indicator's name, and that
 * stored text is the sign it follows the name: written whole, an older document no longer rebuilds to itself and the
 * member's next edit of it is refused (#4906, withdrawn). So it is undone where it is read, for saved indicators too.
 *
 * The first output alone shows the whole name; beside others, the name's first part ("RSI 14 above 70 · RSI 14" names
 * plot 1 "RSI 14 above 70"). Anything else is shown as stored. ⛔ Only a formula indicator of UCT's own: a script's or a
 * Pine import's plot title may equal the cut by chance ("Volume" in "Volume Spike Finder") and is the author's.
 * The server's twin is `api/services/plot_label_text.py`; `tests/fixtures/authoring/shown_plot_labels.json` holds the two
 * equal, case by case.
 */
export function shownPlotLabel(def, plot) {
  const stored = (plot && typeof plot.label === 'string' && plot.label) || (plot && plot.key) || ''
  const compute = (def && def.compute) || {}
  if (compute.kind !== 'ast' || compute.runtimeObjects || fromPine(def.meta)) return stored
  const plots = (Array.isArray(def.plots) ? def.plots : []).filter((p) => p && p.style !== 'hlines' && !isInternalColumn(def, p))
  if (!plots.length || plots[0].key !== plot.key || !isChipCut(def.meta && def.meta.name, stored)) return stored
  const whole = String(def.meta.name).trim()
  return plots.length === 1 ? shownIndicatorName(def, whole) : whole.split(' · ')[0].trim() || stored
}
