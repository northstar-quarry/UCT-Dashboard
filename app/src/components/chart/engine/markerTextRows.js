// app/src/components/chart/engine/markerTextRows.js
//
// ⭐⭐ (2026-12-21, rig ask capability N535: "the self-check found the overlapping result labels but offered the fix to the
// member") THE WORDS BESIDE TWO MARKS DO NOT LIE ON EACH OTHER. A mark's text is centred on its bar, so the texts of marks
// on neighbouring bars ("-0.30" and "-0.19" over two losing exits) printed one over the other. A text that would lie on
// one already written stands one row further from its bar instead, at most `MAX_ROWS_OUT` rows out.
// ⛔ A text that overlaps nothing is written exactly where it was. Nothing is hidden, shortened or moved sideways, and the
// mark itself never moves.
// ⭐⭐ (2027-01-01, state_machine-013 of a fresh run: "EXP" and "BLD" printed on each other) ...NOR ON ANOTHER OUTPUT'S OF THE SAME
// INDICATOR (`createTextLedgers`), and a mark that IS a word (`char: 'BLD'`) is such a text. An output gives way to those
// placed before it in its program, never the other way round, so the rows hold still from one paint to the next.
// ⛔ Only the marks one output draws through the chart's own glyphs (`markerPrimitive.js::paintGlyphMarkers`): the
// library's four shapes write their own text. `door_self_verify.check_labels_overlap` counts the same way.
// Pure: a width and a place in, a distance out.

/** One row of mark text (an 11 px line and its leading). */
export const TEXT_ROW_PX = 12
/** A text goes at most this many rows out from where it would stand; with none free it stays where it was. */
export const MAX_ROWS_OUT = 3
/** px kept between two texts side by side. */
const SIDE_GAP = 2
/** The texts already written that a new one is checked against: the newest, which are the ones near it (marks are painted
 *  in bar order). Paint stays one short scan per mark however many there are. */
const KEPT = 48
const TEXT_H = 11
/** ...and the most of one output's that the outputs after it are checked against. */
const SHARED = 300

/** The texts of one indicator's outputs in one pane: `seat(key)` is one output's place in that row of outputs. */
export function createTextLedgers() {
  const held = new Map()
  let n = 0
  return {
    seat(key) {
      const me = n++
      if (!held.has(key)) held.set(key, new Map())
      const of = held.get(key)
      return {
        before: () => { const out = []; for (const [k, placed] of of) if (k < me) out.push(...placed); return out },
        keep: (placed) => { of.set(me, placed) },
        leave: () => { of.delete(me) },
      }
    },
  }
}

/** @param before  texts that stand already, which these give way to */
export function createTextRows(before = []) {
  const placed = []
  const all = []
  const keep = (box) => {
    placed.push(box)
    all.push(box)
    if (all.length > SHARED) all.shift()
    if (placed.length > KEPT) placed.shift()
  }
  return {
    /** ⭐ (2027-01-01, a strip of weather icons with "CLOUD" printed through it) a text that stands where it is whatever is
     *  there, its centre at (x, y): a symbol of a strip. What is written after it keeps off it. */
    stand(width, x, y, tall) {
      if (width > 0 && Number.isFinite(x) && Number.isFinite(y)) keep({ x0: x - width / 2, x1: x + width / 2, y0: y - tall / 2, y1: y + tall / 2 })
    },
    /** Every text placed here (the newest `SHARED` of them), for the outputs after this one. */
    placed: all,
    /** How far the text moves away from its bar (down the screen under a bar, up above one).
     *  @param width  the text's width   @param x its centre   @param base its y: its top under a bar, its bottom above one
     *  @param tall   its height (a mark that is a word is drawn larger than the words beside one) */
    offset(width, x, base, under, tall = TEXT_H) {
      if (!(width > 0) || !Number.isFinite(x) || !Number.isFinite(base)) return 0
      const x0 = x - width / 2 - SIDE_GAP / 2
      const x1 = x + width / 2 + SIDE_GAP / 2
      const row = tall + TEXT_ROW_PX - TEXT_H
      const at = (rows) => { const y0 = under ? base + rows * row : base - rows * row - tall; return { x0, x1, y0, y1: y0 + tall } }
      const meets = (b) => (p) => p.x0 < b.x1 && p.x1 > b.x0 && p.y0 < b.y1 && p.y1 > b.y0
      const free = (b) => !placed.some(meets(b)) && !before.some(meets(b))
      let rows = 0
      while (rows <= MAX_ROWS_OUT && !free(at(rows))) rows += 1
      if (rows > MAX_ROWS_OUT) rows = 0
      keep(at(rows))
      return rows ? (under ? 1 : -1) * rows * row : 0
    },
  }
}
