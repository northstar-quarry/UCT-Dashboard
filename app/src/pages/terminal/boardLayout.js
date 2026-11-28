// UCT Terminal — the BOARD'S ARRANGEMENTS and RESIZED SPLITS (gap audit C7). Pure; tests in
// boardLayout.test.js. The shell (and BoardTabsChrome) import it; boardModel.js does NOT, because the
// board model rides the Notebook's first-open path (commandInterchange) and this table does not need to.
//
// Decisions (the integrator's, under the owner's delegation of 2026-11-19 / 2026-11-24):
//   · A board shows 1, 2, 3, 4, 6 or 8 panels (boardModel PANEL_COUNTS); 5 and 7 are what closing one
//     of six or eight leaves. Each count has named arrangements; its FIRST is today's arrangement
//     (1 · two side by side · three columns · two by two), so every saved board opens as before.
//   · A template is CSS grid-template-areas, one string per row, one letter per panel in board order
//     (`a` is panel 1). A panel spanning two cells repeats its letter.
//   · Splits are resized on the desktop tier only (>= 1025px). Phone and tablet stack panels as they
//     always did: no dividers, sizes ignored.
//   · Sizes are whole percents per track, each TRACK_MIN..TRACK_MAX, adding to 100, kept per board and
//     per arrangement (`sizes[id]`). Even tracks are never stored, so a board nobody resized stores
//     nothing new, and draws `1fr` tracks exactly as before.
import { TRACK_MAX, TRACK_MIN, layoutGeometry } from './boardModel'

const A = (id, label, rows) => Object.freeze({ id, label, rows: Object.freeze(rows) })

/** Every count's arrangements; the first of each is its default. */
export const ARRANGEMENTS = Object.freeze({
  1: [A('1a', 'One panel', ['a'])],
  2: [A('2a', 'Side by side', ['ab']), A('2b', 'Stacked', ['a', 'b'])],
  3: [A('3a', 'Three columns', ['abc']), A('3b', 'One big, two stacked', ['ab', 'ac']),
    A('3c', 'One wide, two below', ['aa', 'bc'])],
  4: [A('4a', 'Two by two', ['ab', 'cd']), A('4b', 'One big, three stacked', ['ab', 'ac', 'ad']),
    A('4c', 'Four columns', ['abcd'])],
  5: [A('5a', 'One big, four beside', ['abc', 'ade'])],
  6: [A('6a', 'Three by two', ['abc', 'def']), A('6b', 'Two by three', ['ab', 'cd', 'ef'])],
  7: [A('7a', 'One big, six beside', ['abcd', 'aefg'])],
  8: [A('8a', 'Four by two', ['abcd', 'efgh'])],
})

const BY_ID = new Map(Object.values(ARRANGEMENTS).flat().map((a) => [a.id, a]))

export const arrangementsFor = (count) => ARRANGEMENTS[count] || ARRANGEMENTS[1]
export const findArrangement = (id) => BY_ID.get(id) || null

/** The arrangement a layout shows: the one chosen for its count, else the count's first. */
export function arrangementOf(layout) {
  const count = layout?.count || 1
  const id = layout?.arr?.[String(count)]
  const a = id ? BY_ID.get(id) : null
  return a && a.id[0] === String(count) ? a : arrangementsFor(count)[0]
}

export const colsOf = (a) => a.rows[0].length
export const rowsOf = (a) => a.rows.length

/** `n` whole percents adding to 100, the remainder on the last tracks (3 -> 33 33 34). */
export function evenTracks(n) {
  const base = Math.floor(100 / n)
  const extra = 100 - base * n
  return Array.from({ length: n }, (_, i) => base + (i >= n - extra ? 1 : 0))
}

const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i])
const isEven = (t) => same(t, evenTracks(t.length))

/** `{ c, r }` the tracks an arrangement draws on this layout: stored when they fit, else even. */
export function trackSizes(layout, a = arrangementOf(layout)) {
  const s = layout?.sizes?.[a.id] || {}
  const c = Array.isArray(s.c) && s.c.length === colsOf(a) ? s.c : evenTracks(colsOf(a))
  const r = Array.isArray(s.r) && s.r.length === rowsOf(a) ? s.r : evenTracks(rowsOf(a))
  return { c, r }
}

/** The track list as CSS: `1fr` tracks when even (exactly today's grid), else `60fr 40fr`. */
const tracksCss = (t) => (t.length < 2 || isEven(t) ? t.map(() => '1fr') : t.map((x) => `${x}fr`)).join(' ')

/** Running edges: [0, 60, 100] for [60, 40]. */
const edges = (t) => t.reduce((out, x) => [...out, out[out.length - 1] + x], [0])

/**
 * The grid's CSS variables for an arrangement and its tracks. The shell puts them on the grid's
 * `style`; a divider drag writes the same names straight onto the element (no React render).
 * `--bl-x<k>` / `--bl-y<k>` are the running edges in percent, which the dividers are placed on.
 */
export function gridVars(a, { c, r }) {
  const out = {
    '--bl-cols': tracksCss(c),
    '--bl-rows': tracksCss(r),
    '--bl-areas': a.rows.map((row) => `"${row.split('').join(' ')}"`).join(' '),
  }
  edges(c).forEach((x, k) => { out[`--bl-x${k}`] = `${x}%` })
  edges(r).forEach((y, k) => { out[`--bl-y${k}`] = `${y}%` })
  return out
}

/**
 * Where an arrangement can be resized. A column divider `k` sits between columns k-1 and k and runs
 * over the rows `from..to` (track indexes, `to` exclusive) where two different panels meet across
 * that line; a row divider the same way round. `1+3` has one full-height column divider and two row
 * dividers over the right column only.
 */
export function dividersOf(a) {
  const out = []
  const grid = a.rows.map((row) => row.split(''))
  const nr = grid.length
  const nc = grid[0].length
  const runs = (axis, k, n, meets) => {
    let from = null
    for (let i = 0; i <= n; i += 1) {
      const m = i < n && meets(i)
      if (m && from == null) from = i
      if (!m && from != null) { out.push({ axis, k, from, to: i }); from = null }
    }
  }
  for (let k = 1; k < nc; k += 1) runs('col', k, nr, (i) => grid[i][k - 1] !== grid[i][k])
  for (let k = 1; k < nr; k += 1) runs('row', k, nc, (j) => grid[k - 1][j] !== grid[k][j])
  return out
}

/** Move edge `k` of a track list to `at` percent, trading size between tracks k-1 and k only; each
 *  stays within TRACK_MIN..TRACK_MAX. Unrounded (a drag in progress); `roundTracks` before storing. */
export function placeEdge(tracks, k, at) {
  const t = tracks.slice()
  const before = t.slice(0, k - 1).reduce((s, x) => s + x, 0)
  const pair = t[k - 1] + t[k]
  const lo = Math.max(TRACK_MIN, pair - TRACK_MAX)
  const hi = Math.min(TRACK_MAX, pair - TRACK_MIN)
  if (lo > hi) return t
  const left = Math.min(hi, Math.max(lo, at - before))
  t[k - 1] = left
  t[k] = pair - left
  return t
}

/** Whole percents adding to 100, each within bounds (largest-remainder rounding). */
export function roundTracks(tracks) {
  const floor = tracks.map((x) => Math.floor(x))
  let left = 100 - floor.reduce((s, x) => s + x, 0)
  const order = tracks.map((x, i) => [x - Math.floor(x), i]).sort((p, q) => q[0] - p[0])
  for (const [, i] of order) { if (left <= 0) break; floor[i] += 1; left -= 1 }
  return floor.map((x) => Math.min(TRACK_MAX, Math.max(TRACK_MIN, x)))
}

/** The edge `k`'s range, for `aria-valuemin` / `aria-valuemax`. */
export function edgeRange(tracks, k) {
  const before = tracks.slice(0, k - 1).reduce((s, x) => s + x, 0)
  const pair = tracks[k - 1] + tracks[k]
  return { min: before + Math.max(TRACK_MIN, pair - TRACK_MAX), max: before + Math.min(TRACK_MAX, pair - TRACK_MIN) }
}

/** The layout with arrangement `id` chosen for its count (the count's first removes the choice). */
export function setArrangement(layout, id) {
  const a = BY_ID.get(id)
  if (!a || a.id[0] !== String(layout.count)) return layout
  const arr = { ...(layout.arr || {}) }
  if (a === arrangementsFor(layout.count)[0]) delete arr[String(layout.count)]
  else arr[String(layout.count)] = a.id
  return withGeometry(layout, { arr, sizes: layout.sizes })
}

/** The layout with one axis of arrangement `id` resized (`axis` 'c' or 'r'); even tracks, or a list
 *  that does not fit, remove that axis. Never touches a panel: nothing remounts. */
export function setTrackSizes(layout, id, axis, tracks) {
  const a = BY_ID.get(id)
  if (!a || (axis !== 'c' && axis !== 'r')) return layout
  const want = axis === 'c' ? colsOf(a) : rowsOf(a)
  const t = Array.isArray(tracks) && tracks.length === want ? roundTracks(tracks) : null
  const sizes = { ...(layout.sizes || {}) }
  const entry = { ...(sizes[id] || {}) }
  if (t && !isEven(t)) entry[axis] = t
  else delete entry[axis]
  if (Object.keys(entry).length) sizes[id] = entry
  else delete sizes[id]
  return withGeometry(layout, { arr: layout.arr, sizes })
}

function withGeometry(layout, geo) {
  const { arr: _a, sizes: _s, ...rest } = layout
  return { ...rest, ...layoutGeometry(geo) }
}
