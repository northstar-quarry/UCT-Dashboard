// app/src/components/chart/engine/objectBoxText.js
//
// ⭐ (2027-01-01) THE WORDS INSIDE A JAVASCRIPT INDICATOR'S BOXES DO NOT LIE ON EACH OTHER. Two zones at nearly one price, each
// reaching the right edge, printed one name over the other ("Demand (tested)" twice at 250: neither could be read). Labels
// have had such passes since 2026-12-21 (`objectLabelStagger.js`); a box's own text had none.
// A text that would lie on another SLIDES ALONG INSIDE ITS OWN BOX, by the least it takes; where the box is too short for
// that, it goes to the box's top or bottom row. The newest box's text keeps its place, older ones give way.
// ⛔ A text that lies on no other does not move, and none is hidden, shortened or taken out of its box: one with no free place
// stays where its author put it.
// ⛔ Never a Pine script's nor a ported one's (its text stands where the script's own platform stands it): the caller asks for
// the chart's own scripts only (`state.boxTextInView`).
// Pure: rectangles in, places out.

/** px kept between two texts side by side. */
export const TEXT_GAP = 6
/** The newest this many texts are set apart; older ones stay where they are. */
export const TEXT_CAP = 300

const meets = (a, b) => a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0

/**
 * @param texts  `{x0, x1, y0, y1, from, to, top, bottom}` in the order drawn (oldest first): the text's own rectangle, the
 *               part of its box it may slide along, and the box's top and bottom
 * @returns {Array<{dx:number, dy:number}|null>} how far each moves; null where it does not
 */
export function placeBoxTexts(texts, { gap = TEXT_GAP, cap = TEXT_CAP } = {}) {
  const out = new Array(texts.length).fill(null)
  const first = Math.max(0, texts.length - cap)
  const placed = []
  for (let i = texts.length - 1; i >= first; i -= 1) {
    const t = texts[i]
    const own = { x0: t.x0, x1: t.x1, y0: t.y0, y1: t.y1 }
    let at = own
    if (placed.some((p) => meets(own, p))) {
      const wide = t.x1 - t.x0
      const tall = t.y1 - t.y0
      const rows = [t.y0, t.top + 2, t.bottom - 2 - tall].filter((y, k) => k === 0 || (y >= t.top && y + tall <= t.bottom))
      at = null
      for (const y of rows) {
        const row = placed.filter((p) => p.y0 < y + tall && p.y1 > y)
        // beside each text on this row, and its own place: the nearest that is free
        const places = [t.x0, ...row.flatMap((p) => [p.x1 + gap, p.x0 - gap - wide])]
          .filter((x) => x === t.x0 || (x >= t.from && x + wide <= t.to))
          .sort((a, b) => Math.abs(a - t.x0) - Math.abs(b - t.x0))
        const x = places.find((v) => !row.some((p) => v < p.x1 && v + wide > p.x0))
        if (x !== undefined) { at = { x0: x, x1: x + wide, y0: y, y1: y + tall }; break }
      }
      if (at) out[i] = { dx: at.x0 - t.x0, dy: at.y0 - t.y0 }
      else at = own
    }
    placed.push(at)
  }
  return out
}
