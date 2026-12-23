// Where things go in the pictures of a list. Pure: numbers in, numbers out.

/** The next step up that people count in: 1, 2 or 5, times a power of ten. */
export function niceStep(width) {
  const unit = 10 ** Math.floor(Math.log10(width))
  return [1, 2, 5, 10].map(m => m * unit).find(s => width <= s * (1 + 1e-9))
}
const clean = v => Number(v.toPrecision(12))

/** { ticks, step } between two numbers, `want` of them at most, `least` apart. */
export function ticksOf(lo, hi, want = 5, least = 0) {
  if (!(hi > lo)) return { ticks: [lo], step: 1 }
  const step = Math.max(least, niceStep((hi - lo) / Math.max(1, want)))
  const ticks = []
  for (let v = Math.ceil(lo / step - 1e-9) * step; v <= hi + step * 1e-9; v += step) ticks.push(clean(v))
  return { ticks, step }
}

/** One direction of a scatter: { at(value) -> px, off(px) -> value, ticks, step, log }. Values with a long tail (market
 *  caps) are laid out by how many times bigger, not how much: the rule the server cuts a spread's bars by (analysis.py).
 *  A few far-out stocks do not set the scale: they stand on the edge. */
export function axisOf(values, from, to, want) {
  const v = values.filter(Number.isFinite).sort((a, b) => a - b)
  const share = s => v[Math.round((v.length - 1) * s)]
  let [lo, hi] = v.length >= 50 ? [share(0.01), share(0.99)] : [v[0] ?? 0, v.at(-1) ?? 1]
  const log = v[0] > 0 && hi >= 10 * lo && share(0.5) - lo < 0.1 * (hi - lo)
  if (log) {
    lo = Math.log10(lo); hi = Math.log10(hi)
    const pad = (hi - lo) * 0.04 || 0.1
    lo -= pad; hi += pad
    const every = Math.max(1, Math.ceil((hi - lo) / Math.max(1, want)))
    const ticks = []
    for (let p = Math.ceil(lo); p <= hi; p += every) ticks.push(clean(10 ** p))
    if (ticks.length < 2) for (let p = Math.floor(lo); p <= hi; p++) for (const m of [2, 5]) { const t = p + Math.log10(m); if (t > lo && t < hi) ticks.push(clean(10 ** t)) }
    ticks.sort((a, b) => a - b)
    const at = x => from + (Math.min(hi, Math.max(lo, Math.log10(Math.max(x, 1e-12)))) - lo) / (hi - lo) * (to - from)
    return { at, off: px => 10 ** (lo + (px - from) / (to - from) * (hi - lo)), ticks, step: ticks[0] ?? 1, log }
  }
  const one = hi > lo ? null : lo // every stock has the same value: it stands in the middle, and is the only one named
  if (one !== null) { const wide = Math.abs(lo) * 0.05 || 1; lo -= wide; hi += wide }
  const pad = (hi - lo) * 0.04
  lo -= pad; hi += pad
  const { ticks, step } = one !== null ? { ticks: [one], step: one || 1 } : ticksOf(lo, hi, want, v.every(Number.isInteger) ? 1 : 0) // a rank has no halves
  return { at: x => from + (Math.min(hi, Math.max(lo, x)) - lo) / (hi - lo) * (to - from), off: px => lo + (px - from) / (to - from) * (hi - lo), ticks, step, log }
}

/** Boxes for `items` ({ size }) that fill x, y, w, h, each with an area in proportion and as square as they can be.
 *  Largest first; [{ item, x, y, w, h }]. */
export function squarify(items, x, y, w, h) {
  const left = items.filter(i => i.size > 0).sort((a, b) => b.size - a.size)
  const total = left.reduce((n, i) => n + i.size, 0)
  if (!total || w <= 0 || h <= 0) return []
  const per = w * h / total
  const out = []
  const worst = (row, sum, side) => Math.max(side * side * row[0].size * per / (sum * per) ** 2, (sum * per) ** 2 / (side * side * row.at(-1).size * per))
  while (left.length) {
    const side = Math.min(w, h)
    const row = [left.shift()]
    let sum = row[0].size
    while (left.length && worst([...row, left[0]], sum + left[0].size, side) <= worst(row, sum, side)) { sum += left[0].size; row.push(left.shift()) }
    const thick = left.length ? sum * per / side : w <= h ? h : w
    let at = 0
    for (const item of row) {
      const long = item.size / sum * side
      out.push(w <= h ? { item, x: x + at, y, w: long, h: thick } : { item, x, y: y + at, w: thick, h: long })
      at += long
    }
    if (w <= h) { y += thick; h -= thick } else { x += thick; w -= thick }
  }
  return out
}

/** How wide a symbol is in the app's type, `px` tall: measured, a W is four times an I. */
export const wideOf = (symbol, px) => px * [...symbol].reduce((n, c) => n + (c === 'W' ? 1.1 : c === 'M' ? 0.92 : c === 'J' ? 0.47 : c === 'I' || c === '.' ? 0.27 : 0.78), 0)

/** Which dots can have their name beside them without one name over another or over a dot: the first ones asked for get
 *  theirs first. `dots`: [{ x, y, r, text }], `text`: how tall the names are, in px; returns [{ i, x, y, end }], the left end of each name and its middle. */
export function placeNames(dots, { left = 0, width, height, text = 11, most = 24 }) {
  const line = text * 1.2
  const taken = []
  const hits = (a, b) => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1
  const names = []
  for (let i = 0; i < dots.length && names.length < most; i++) {
    const d = dots[i], w = wideOf(d.text, text)
    const spots = [[d.x + d.r + 3, d.y], [d.x - d.r - 3 - w, d.y], [d.x - w / 2, d.y - d.r - line / 2 - 1], [d.x - w / 2, d.y + d.r + line / 2 + 1]]
    const spot = spots.map(([x, y]) => ({ x0: x, x1: x + w, y0: y - line / 2, y1: y + line / 2 }))
      .find(b => b.x0 >= left && b.x1 <= width && b.y0 >= 0 && b.y1 <= height && !taken.some(t => hits(t, b))
        && !dots.some((o, j) => j !== i && hits(b, { x0: o.x - o.r, x1: o.x + o.r, y0: o.y - o.r, y1: o.y + o.r })))
    if (!spot) continue
    taken.push(spot)
    names.push({ i, x: spot.x0, y: (spot.y0 + spot.y1) / 2 })
  }
  return names
}

/** How wide words are, near enough to tell whether two of them meet. */
export const wordsWide = (words, px) => words.length * px * 0.58
/** Where a line's name goes: over the line, or against the edge it would cross. */
export const placeEnd = (x, text, width) => { const half = text.length * 3.2; return x < half + 4 ? { x: 4, anchor: 'start' } : x > width - half - 4 ? { x: width - 4, anchor: 'end' } : { x, anchor: 'middle' } }
/** A bar standing on `base`, rounded at its far end; `y` below the base hangs it. */
export const barPath = (x, w, y, base) => { const r = Math.min(4, w / 2, Math.max(0, base - y)); return `M${x},${base}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${base}Z` }
