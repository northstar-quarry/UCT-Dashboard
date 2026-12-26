// app/src/components/chart/engine/objectPointSizes.js
//
// ⭐⭐ ENGINE 52 — PINE v6's INTEGER TEXT SIZE, IN TYPOGRAPHIC POINTS: the sizes the Pine v6
// reference EQUATES with a `size.*` word (`docs/pine/pine-presentation-spec.md` 4.3.1 and
// C115, verbatim from the reference), one table per family:
//   · labels (`size`):                 auto 0, tiny ~7, small ~10, normal 12, large 18, huge 24
//   · boxes and table cells (`text_size`): auto 0, tiny 8, small 10, normal 14, large 20, huge 36
// ⭐⭐ ENGINE 152 — EVERY WHOLE NUMBER IS DRAWN, AS THAT MANY PIXELS (`hist-check-515`: labels at 6 to 14, 16, 18, 24 and 36; `-512`: cells at 11 and
// 20; `-502`: a box at 14). ⚰️ Any but the words' own was withheld with its drawing, `text_size = 11` among them, the commonest there is. ⛔ One below 0
// or not whole is still withheld by name (`pine:text-size-points-unwitnessed`): Pine takes neither, so no capture shows one.
export const POINT_SIZE_ANCHORS = Object.freeze({
  label: Object.freeze({ tiny: 7, small: 10, normal: 12, large: 18, huge: 24 }),
  boxTable: Object.freeze({ tiny: 8, small: 10, normal: 14, large: 20, huge: 36 }),
})

/** Is this a size Pine takes as a number: 0 (`size.auto`) or any whole number above it? */
export const isPointSize = (pt) => Number.isInteger(pt) && pt >= 0

/** A point size → the `size.*` word the reference equates it with, or null (unwitnessed). */
export function pointSizeWord(pt, kind = 'label') {
  if (pt === 0) return 'auto'
  const anchors = POINT_SIZE_ANCHORS[kind] || POINT_SIZE_ANCHORS.label
  for (const [word, p] of Object.entries(anchors)) if (p === pt) return word
  return null
}
