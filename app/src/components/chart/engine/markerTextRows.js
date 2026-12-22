// app/src/components/chart/engine/markerTextRows.js
//
// ⭐⭐ (2026-12-21, rig ask capability N535: "the self-check found the overlapping result labels but offered the fix to the
// member") THE WORDS BESIDE TWO MARKS DO NOT LIE ON EACH OTHER. A mark's text is centred on its bar, so the texts of marks
// on neighbouring bars ("-0.30" and "-0.19" over two losing exits) printed one over the other. A text that would lie on
// one already written stands one row further from its bar instead, at most `MAX_ROWS_OUT` rows out.
// ⛔ A text that overlaps nothing is written exactly where it was. Nothing is hidden, shortened or moved sideways, and the
// mark itself never moves.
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

export function createTextRows() {
  const placed = []
  return {
    /** How far the text moves away from its bar (down the screen under a bar, up above one).
     *  @param width  the text's width   @param x its centre   @param base its y: its top under a bar, its bottom above one */
    offset(width, x, base, under) {
      if (!(width > 0) || !Number.isFinite(x) || !Number.isFinite(base)) return 0
      const x0 = x - width / 2 - SIDE_GAP / 2
      const x1 = x + width / 2 + SIDE_GAP / 2
      const at = (rows) => { const y0 = under ? base + rows * TEXT_ROW_PX : base - rows * TEXT_ROW_PX - TEXT_H; return { x0, x1, y0, y1: y0 + TEXT_H } }
      const free = (b) => !placed.some((p) => p.x0 < b.x1 && p.x1 > b.x0 && p.y0 < b.y1 && p.y1 > b.y0)
      let rows = 0
      while (rows <= MAX_ROWS_OUT && !free(at(rows))) rows += 1
      if (rows > MAX_ROWS_OUT) rows = 0
      placed.push(at(rows))
      if (placed.length > KEPT) placed.shift()
      return rows ? (under ? 1 : -1) * rows * TEXT_ROW_PX : 0
    },
  }
}
