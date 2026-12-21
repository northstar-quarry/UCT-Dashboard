// app/src/pages/charts/groupSymsStore.js
//
// ⭐ THE COLOUR GROUPS' SYMBOLS, OUTSIDE THE BOARD'S RENDER (switch render cuts, 2026-11-20).
//
// `groupSyms` was ChartsWorkspaceBoard STATE, so every symbol switch re-rendered the whole board: its own
// ~4,000-line body, the grid, every widget host and every widget under them, the ones that show no symbol
// at all included (measured on production, 2026-11-20, a render probe on the flip proof: the switch's
// first render pass was the entire board, and in it not even the charts' requested symbol had moved yet).
//
// The board now owns this store instead, and `useWorkspace()` subscribes to it
// (`WorkspaceContext.jsx`): a symbol change re-renders the components that read the workspace, and the
// board, the grid and the widget hosts stay as they are. The workspace value itself no longer changes on a
// switch. Writes keep `useState`'s shape (a value or an updater; an unchanged value is no write).

export function createGroupSymsStore(initial) {
  let snap = initial
  const subs = new Set()
  // ⚡⚡ (2026-12-19, the imperative swap: ChartsWorkspace setGroupSym) a group whose charts were SWAPPED to a symbol in the
  // press, its write following after the frame: color -> that symbol. `shown()` is what the screen shows (the page title
  // reads it: ChartsTitleSync), `get()` what React renders.
  let ahead = null
  const shownSubs = new Set()
  return {
    get: () => snap,
    shown: () => (ahead ? { ...snap, ...ahead } : snap),
    /** The group `color` shows `sym` ahead of its write (null: no longer; `quiet`: nobody is told, the write that follows tells). */
    showAhead: (color, sym, { quiet = false } = {}) => {
      if (sym == null) {
        if (!ahead || !(color in ahead)) return
        delete ahead[color]
        if (!Object.keys(ahead).length) ahead = null
      } else {
        if (ahead && ahead[color] === sym) return
        ahead = { ...(ahead || {}), [color]: sym }
      }
      if (!quiet) for (const fn of [...shownSubs]) fn()
    },
    subscribeShown: (fn) => { shownSubs.add(fn); return () => { shownSubs.delete(fn) } },
    subscribe: (fn) => { subs.add(fn); return () => { subs.delete(fn) } },
    set: (next) => {
      const v = typeof next === 'function' ? next(snap) : next
      if (Object.is(v, snap)) return
      snap = v
      for (const fn of [...subs]) fn()
    },
  }
}

/** (2026-12-19) the longest a swapped group's write waits for its frame (a hidden window runs none) */
export const GROUP_AHEAD_BACKSTOP_MS = 250

/**
 * ⚡⚡ (2026-12-19, THE IMPERATIVE SWAP: ChartsWorkspace setGroupSym, hooks/handoffGroups decideGroupShow `swap`) THE WRITES OF
 * THE GROUPS A PRESS SWAPPED. A group whose charts all showed the new symbol in the press ('applied') is written AFTER the
 * frame that shows it (the next frame, then a task: React renders the board's catch-up then, never before the paint), and
 * shows it meanwhile (`store.showAhead`: the page title). ⛔ LATEST PRESS WINS: any later press of the group drops a write
 * still waiting (it writes its own, now or after its frame); a write whose group another writer moved meanwhile (a layout
 * restore) is dropped too. `showing(color)` is the symbol the group shows (a press is compared with it, never with the store);
 * `settleBefore` renders a waiting write before a press that moves on from it.
 */
export function createAheadWrites(store) {
  const ahead = {}   // color -> { sym, base, flush, raf, timer, backstop }
  const cancel = (d) => {
    if (d.raf != null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(d.raf)
    if (d.timer != null) clearTimeout(d.timer)
    if (d.backstop != null) clearTimeout(d.backstop)
    d.raf = d.timer = d.backstop = null
  }
  return {
    pending: (color) => (ahead[color] ? ahead[color].sym : null),
    showing: (color) => (ahead[color] ? ahead[color].sym : store.get()?.[color]),
    /** The press's write of `sym` to `color`, `decided` the group's answer (beginGroupSwitch): 'applied' waits for the frame. */
    commit(color, sym, decided, write) {
      const was = ahead[color]
      if (was) { delete ahead[color]; cancel(was) }
      if (decided !== 'applied') {
        if (was) store.showAhead?.(color, null, { quiet: true })
        write()
        return
      }
      const d = { sym, base: store.get()?.[color], flush: null, raf: null, timer: null, backstop: null }
      d.flush = () => {
        if (ahead[color] !== d) return
        delete ahead[color]
        cancel(d)
        const own = store.get()?.[color] === d.base
        store.showAhead?.(color, null, { quiet: own })
        if (own) write()
      }
      ahead[color] = d
      store.showAhead?.(color, sym)
      d.raf = typeof requestAnimationFrame === 'function' ? requestAnimationFrame(() => { d.raf = null; d.timer = setTimeout(d.flush, 0) }) : null
      d.backstop = setTimeout(d.flush, GROUP_AHEAD_BACKSTOP_MS)
    },
    /** ⛔ A PRESS OF `color` TO ANOTHER SYMBOL WHILE A SWAP'S WRITE STILL WAITS (two presses inside one frame): that write goes
     *  out NOW and is rendered at once (`flushSync`), before the press decides, so every chart's React state holds what the
     *  screen shows (its handoff took the swapped symbol). Without it a press back to the symbol React still held was no
     *  change to the charts' handoffs, and the screen kept the swapped one under a store that named the old. */
    settleBefore(color, sym, flushSync = null) {
      const d = ahead[color]
      if (!d || d.sym === sym) return
      if (typeof flushSync === 'function') flushSync(() => d.flush())
      else d.flush()
    },
    /** Every write still waiting, now (the board unmounting: the store outlives it). */
    flushAll() { for (const d of Object.values(ahead)) d.flush() },
  }
}

/**
 * ⭐ ONE BOARD'S VIEW OF THE GROUPS' SYMBOLS (2026-11-27, the board keep-alive's layer mode; boardVisibility.js).
 *
 * A hidden layer board stays mounted, so a symbol switch on the board in front would switch its linked charts too (each
 * a bar-store key it no longer subscribes to). Each board slot reads `source` through this view instead: while the
 * board's handle `vis` is hidden the view holds the symbols as of the hide and tells nobody of a change; the show
 * reads `source` again, and tells its readers only when the symbols moved meanwhile. Writes go to `source`.
 * The view is the slot's for life (its identity never changes at a hide or a show, so neither re-renders a reader).
 * ⛔ `scope` is the SOURCE: the identity the board's group decisions are keyed on (handoffGroups.js), so a chart reading
 * through a view joins the same decision the board's setGroupSym makes (ChartWidget `groupScope`).
 */
export function createBoardGroupSymsView(source, vis) {
  let held = null   // { snap } while the board is hidden
  const subs = new Set()
  const emit = () => { for (const fn of [...subs]) fn() }
  const onVis = () => {
    if (vis.state !== 'visible') {
      if (!held) held = { snap: source.get() }
    } else if (held) {
      const was = held.snap
      held = null
      if (!Object.is(was, source.get())) emit()
    }
  }
  if (vis?.state === 'hidden') held = { snap: source.get() }
  if (typeof vis?.subscribe === 'function') vis.subscribe(onVis)
  let unsource = null
  return {
    scope: source,
    get: () => (held ? held.snap : source.get()),
    subscribe: (fn) => {
      subs.add(fn)
      if (!unsource) unsource = source.subscribe(() => { if (!held) emit() })
      return () => {
        subs.delete(fn)
        if (!subs.size && unsource) { unsource(); unsource = null }
      }
    },
    set: (next) => source.set(next),
  }
}
