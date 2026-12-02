// app/src/components/chart/builder/studio/studioLayout.js
//
// ─── ⭐ THE STUDIO'S ROOM, AS THE MEMBER SETS IT (2026-12-02, UI part 2) ──────────────────────────────
//
// Two pieces of layout the member controls, both pure here so they can be tested without a browser:
//
//   THE SPLIT (desktop): the conversation column is dragged wider or narrower. The width is remembered per member in
//   this browser's local storage (`splitKey`), read when the studio opens. The pane clamps it (`studioDock.js`): the
//   chart never goes under its minimum.
//
//   THE SHEET (phone): the conversation is a bottom sheet with three snap points. `peek` leaves the chart almost the
//   whole pane (the box and one line), `half` is the conversation beside a chart that still reads, `full` covers the
//   chart for reading a long answer. The pane reserves room for the sheet only up to `half`: at `full` the sheet lies
//   over the chart instead of squeezing it to a sliver.

/** Local-storage key of one member's split width. */
export const SPLIT_KEY = 'uct.createIndicator.splitWidth'
export const splitKey = (userId) => `${SPLIT_KEY}:${userId === null || userId === undefined || userId === '' ? 'anon' : String(userId)}`
/** The narrowest and widest a stored width may be read as (a corrupt value reads as "not set"). */
export const SPLIT_MIN = 300
export const SPLIT_MAX = 760
/** One arrow-key press on the handle. */
export const SPLIT_STEP = 24

const store = () => {
  try { return typeof window !== 'undefined' && window.localStorage ? window.localStorage : null } catch { return null }
}

/** The member's remembered width, or null (never set, unreadable, or out of range). */
export function readSplitWidth(userId) {
  const s = store()
  if (!s) return null
  try {
    const raw = s.getItem(splitKey(userId))
    if (raw === null) return null
    const v = Number(raw)
    return Number.isFinite(v) && v >= SPLIT_MIN && v <= SPLIT_MAX ? Math.round(v) : null
  } catch { return null }
}

/** Remember the member's width (null forgets it: back to the pane's own 40% rule). */
export function writeSplitWidth(userId, width) {
  const s = store()
  if (!s) return false
  try {
    if (width === null || width === undefined) { s.removeItem(splitKey(userId)); return true }
    s.setItem(splitKey(userId), String(clampSplit(width)))
    return true
  } catch { return false }
}

export const clampSplit = (w) => Math.round(Math.max(SPLIT_MIN, Math.min(SPLIT_MAX, Number(w) || SPLIT_MIN)))

// ─── the phone sheet ───

export const SHEET_SNAPS = Object.freeze(['peek', 'half', 'full'])
/** The peek height: the grabber, one line of what is built, and the box. */
export const SHEET_PEEK_PX = 156
export const SHEET_HALF_SHARE = 0.46
export const SHEET_FULL_SHARE = 0.9
export const SNAP_WORDS = Object.freeze({ peek: 'small', half: 'half the screen', full: 'full screen' })

/** The sheet's height at a snap point in a pane `hostH` tall. */
export function sheetHeight(snap, hostH) {
  const h = Number.isFinite(hostH) && hostH > 0 ? hostH : 700
  if (snap === 'peek') return Math.min(SHEET_PEEK_PX, Math.round(h * SHEET_HALF_SHARE))
  if (snap === 'full') return Math.round(h * SHEET_FULL_SHARE)
  return Math.round(h * SHEET_HALF_SHARE)
}

/** What the pane gives up below the chart for the sheet: never more than half (at full the sheet overlays). */
export function sheetRoom(snap, hostH) {
  return Math.min(sheetHeight(snap, hostH), sheetHeight('half', hostH))
}

/** The next snap point up (`dir` > 0) or down (`dir` < 0), stopping at the ends. */
export function nextSnap(snap, dir) {
  const i = Math.max(0, SHEET_SNAPS.indexOf(snap))
  return SHEET_SNAPS[Math.max(0, Math.min(SHEET_SNAPS.length - 1, i + (dir > 0 ? 1 : -1)))]
}

/** The snap point nearest a dragged height. */
export function snapNear(height, hostH) {
  let best = 'half'
  let gap = Infinity
  for (const s of SHEET_SNAPS) {
    const d = Math.abs(sheetHeight(s, hostH) - height)
    if (d < gap) { gap = d; best = s }
  }
  return best
}
