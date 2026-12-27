// The picture a report panel holds, kept ABOVE the row that shows it (Release 3 fix, finding 1). In the panel's chunk.
//
// ⛔ WHY IT IS NOT IN THE ROW. The panel is a card on a wide window and a sheet at 1024 px or narrower
// (ReportFrame.jsx), and the row is mounted again when the window crosses that line. A picture kept in the row's own
// state was lost there, with the member's boxes, their "Hide my amounts" choice and their Remove, and a NEW,
// unmarked picture was then taken and attached by itself. So everything a remount must not lose lives here, with
// the panel: the row only shows it.
// ⛔ IN MEMORY ONLY, like the draft (reportDraft.js): nothing here is written to storage, and it is dropped when the
// panel closes (the picture shows the page as it was).
// ⛔ ONE MEMBER'S. Another member on the page, or a sign-out, empties every keeper there is (dropPictures, called by
// reportDraft.js resetDrafts): the picture, its boxes and anything on its way are gone, and nothing is taken by
// itself for whoever is on the page now.
import { emptyBoxes } from './pictureBoxes'

const open = new Set()

const START = Object.freeze({
  pic: null,          // { blob, width, height, source, hidden, auto }
  boxes: null,        // pictureBoxes.js state (filled in by createPictureKeeper)
  why: 'none',        // the report's word while there is no picture
  grown: false,       // the row has grown to 64 px
  line: '',           // the quiet line under the row
  pageOff: false,     // this browser cannot make a picture of the page
  autoOver: false,    // the automatic picture (or the wait for the server's say) has had its chance
  drops: 0,           // goes up each time another member takes the page (the panel lets go of what it held too)
})

/**
 * One per open panel (ReportPanel.jsx makes it; a row mounted by itself makes its own).
 *   get()         a frozen snapshot of what the row shows (the same object until something changes)
 *   subscribe(fn) for useSyncExternalStore
 *   set(patch)    change what is shown
 * Plain fields, read and written by the row, that a remount must not lose either:
 *   touched    the member has marked, chosen, removed or switched something, or pressed Send: from then on no
 *              picture is ever taken by itself for this open panel
 *   autoTried  the automatic picture was started (once per open panel)
 *   paintedAt  when the row first painted (performance.now()): the automatic picture's 3 s run from there
 *   saidOff    "not available in this browser" has been said once
 *   run        { ctrl, kind: 'page' | 'file', auto } the capture, or the chosen file, in flight
 *   flat       { pic, list, promise } the flattened picture for the boxes as they are
 */
export function createPictureKeeper({ removed = false, tall = false } = {}) {
  let snap = Object.freeze({ ...START, boxes: emptyBoxes(), why: removed ? 'removed' : 'none', grown: tall === true })
  const listeners = new Set()
  const keeper = {
    touched: false,
    autoTried: false,
    paintedAt: null,
    saidOff: false,
    run: null,
    flat: null,
    get: () => snap,
    subscribe(fn) {
      listeners.add(fn)
      return () => { listeners.delete(fn) }
    },
    set(patch) {
      let same = true
      for (const key of Object.keys(patch)) { if (!Object.is(patch[key], snap[key])) { same = false; break } }
      if (same) return
      snap = Object.freeze({ ...snap, ...patch })
      for (const fn of [...listeners]) { try { fn() } catch { /* a listener's own trouble */ } }
    },
    /** Whatever is on its way (a capture, a chosen file) is stopped; its result never arrives. */
    stop() {
      try { keeper.run?.ctrl?.abort() } catch { /* already done */ }
      keeper.run = null
    },
    /** The panel is on the page: a change of member reaches it. */
    attach() { open.add(keeper) },
    /**
     * The row is leaving the page with a capture of the PAGE on its way (the panel closed, or the window crossed
     * 1024 px and the row is mounted again in the panel's other frame): the capture is stopped and its picture never
     * arrives. An automatic one nobody has touched is tried once more by the row that takes its place, when `retry`
     * says its 3 s are not over; otherwise it ends as silently as it began. One the member asked for leaves `line`
     * under the row. A chosen file is left alone: it is not the page's, and lands here when it is ready.
     */
    rowGone(line = '', retry = false) {
      const flight = keeper.run
      if (!flight || flight.kind !== 'page') return
      keeper.stop()
      if (!flight.auto) { if (line) keeper.set({ line }); return }
      if (retry && !keeper.touched) {
        keeper.autoTried = false
        keeper.set({ autoOver: false })
      }
    },
    /** The panel has closed: nothing of the picture is kept. */
    release() {
      open.delete(keeper)
      const flight = keeper.run
      keeper.stop()
      // (in development React mounts everything twice: the automatic picture the first mount started is tried again)
      if (flight?.kind === 'page' && flight.auto && !keeper.touched) keeper.autoTried = false
      keeper.flat = null
      keeper.set({ pic: null, boxes: emptyBoxes(), line: '' })
    },
    /** Another member has taken the page: the picture, its boxes and anything on its way are gone, and nothing is
     *  taken by itself for whoever is here now. */
    drop() {
      keeper.stop()
      keeper.flat = null
      keeper.touched = true
      keeper.set({ pic: null, boxes: emptyBoxes(), why: 'none', line: '', autoOver: true, drops: snap.drops + 1 })
    },
  }
  return keeper
}

/** Another member is on the page, or nobody is: every open panel's picture is dropped from memory. */
export function dropPictures() {
  for (const keeper of [...open]) keeper.drop()
}

/** Tests only: how many panels hold a keeper right now. */
export const openKeepers = () => open.size
