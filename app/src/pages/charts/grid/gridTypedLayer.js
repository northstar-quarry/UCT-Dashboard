// app/src/pages/charts/grid/gridTypedLayer.js
//
// ⚡ (2026-12-30, GOAL1230R: a ticker typed into a Multi Chart cell, its copy on the device, was on screen after 66 ms, 9 of 23 within 60;
// on the linked boards, which flip a hidden chart, after 38) THE GRID'S ONE HIDDEN CHART. The cell the keyboard is in holds it
// (CellChartLayers), the ticker being typed there is drawn in it, and Enter flips. One for the whole grid: the next cell that gets the
// keyboard takes it over. Whether a flip may be shown is the double buffer's own proofs (chart/useDoubleBuffer, consumed as is).
//
//   createGridLayer(board)   the grid's: which cell has it. null where there is none (switch, touch, double buffer off, little memory)
//   createCellTyping(now)    a cell's: its search names the chart's next ticker, by the rules a /charts chart's search does (ChartPane
//                            handleTypedLocal, handleTypedCandidates): the device's copy first, else once the warm brought its rows
import { acquireShadow, BOARD_SHADOWS_MIN_DEVICE_GB } from '../../../components/chart/doubleBuffer'
import { createBoardVisibility } from '../../../components/chart/boardVisibility'
import { soloLayersHere } from '../../../components/chart/useSoloLayers'
import { gridTypedLayerOn, pressNameAheadOn } from '../../../components/chart/pressSwitch'
import { createTypedLocal, publishTypedLocal } from '../../../components/chart/typedLocal'
import { nameTypedOn } from '../../../components/chart/soloTyped'
import { publishTypedNext, typedNextDecided, typedNextFor } from '../../../components/chart/neighborFrames'
import { shadowWhole } from '../../../components/chart/shadowWhole'
import { viewNeed } from '../../../components/chart/paintLog'
import { memberViewDate } from '../../../components/chart/viewDate'
import { viewWindowOfMemberDate } from '../../../components/chart/viewWindow'
import { deviceAhead, deviceWarm, devicePaints, heldPaints, heldRows, typedAhead, typedAheadEnd } from '../../../data/barStore/prefetch'
import { deviceStoreEnabled } from '../../../data/deviceStore/switch'
import { isPairShaped } from '../../../lib/cryptoPairs'
import { afterPaint } from '../../../utils/afterPaint'

export const GRID_LAYER_SCOPE = Object.freeze({ grid: true })
const _up = (s) => String(s || '').toUpperCase()

/** The grid's board under another name, with room for `n` hidden layers (doubleBuffer.acquireShadow counts by board): the rest is held for good. */
function boardWithRoom(board, n) {
  const vis = board ? Object.create(board) : createBoardVisibility({ layer: true })
  const held = []
  for (let r = acquireShadow(vis, {}); r; r = acquireShadow(vis, {})) held.push(r)
  for (const release of held.slice(0, n)) release()
  return vis
}

/** @param {object|null} board  the board handle the grid sits on (boardVisibility.useLayerBoard) */
export function createGridLayer(board) {
  if (!gridTypedLayerOn() || !soloLayersHere(GRID_LAYER_SCOPE, board)) return null
  const gb = globalThis.navigator?.deviceMemory
  if (typeof gb === 'number' && gb <= BOARD_SHADOWS_MIN_DEVICE_GB) return null
  const cells = new Map()   // cell id -> tell its chart (true: it has the layer)
  let holder = null
  return {
    /** the board a cell's chart counts its hidden layer on: with the grid's layer, and without */
    one: boardWithRoom(board, 1),
    none: boardWithRoom(board, 0),
    holds: (id) => id === holder,
    take(id) {
      if (id === holder) return
      const was = cells.get(holder)
      holder = id
      was?.(false)
      cells.get(id)?.(true)
    },
    join(id, tell) {
      cells.set(id, tell)
      if (id === holder) tell(true)
      return () => { if (cells.get(id) === tell) cells.delete(id) }
    },
  }
}

/**
 * @param {() => ({ sym, tf, ext, member }|null)} now  what this cell's chart shows; null while another cell has the layer
 * @returns {{ search: Function, end: Function }}
 */
export function createCellTyping(now) {
  let top = null      // the newest text's first name, whichever way it was told
  let center = null   // ...and the ticker of the chart it was typed into
  let asked = null    // ...and the one whose rows the warm was asked to name
  let ahead = false   // names were read a letter early (typedLocal typedMore)
  const local = createTypedLocal({
    deviceWarm, devicePaints, heldPaints, deviceAhead,
    deviceWarmBackground: (s, tf, o) => deviceWarm(s, tf, { ...o, background: true }),
    publish: (c, s, o) => publishTypedLocal(c, s, { publish: publishTypedNext, topOf: typedNextFor, decided: o?.decided === true, decidedOf: typedNextDecided }),
    letterFirst: (fn) => { if (pressNameAheadOn()) afterPaint(fn); else fn() },
  })
  // (a chart on a day the member went to reads a window ending there: nothing is prepared for that)
  const shown = () => {
    const n = now()
    if (!n || !n.sym || !n.tf) return null
    try { return viewWindowOfMemberDate(memberViewDate(n.member), n.tf) ? null : n } catch { return n }
  }
  const still = (n, s) => { const m = now(); return top === s && !!m && m.sym === n.sym && m.tf === n.tf }
  const extOf = (n, s) => (isPairShaped(s) ? true : n.ext)
  const covers = (n, s) => {
    const ext = extOf(n, s), need = viewNeed(n.member, n.tf)
    const rows = heldRows(s, n.tf, { showExtended: ext, upTo: need }) || 0
    return rows >= need || (rows > 0 && shadowWhole({ sym: s, tf: n.tf, ext }))
  }
  const first = (list, n) => (Array.isArray(list) ? list : []).map(_up).find((s) => s && s !== _up(n?.sym)) || null
  /** The search closed. `chosen`: on a pick, whose name stands until the chart has it (typedLocal `end`). */
  const end = (chosen = false) => {
    local.end(chosen ? {} : { withdraw: true, standing: typedNextFor })
    if (!chosen && top && typedNextFor(center) === top) publishTypedNext(center, null)
    top = asked = null
    if (ahead) { ahead = false; typedAheadEnd({ chosen }) }
  }
  const onTypedLocal = (list, opts) => {
    if (list == null) { end(opts?.selected === true); return }
    const n = shown()
    if (!n || !deviceStoreEnabled()) return
    top = first(list, n); center = _up(n.sym)
    const decided = opts?.decided === true && !!top
    local.report(list, { center, tf: n.tf, showExtended: extOf(n, top), decided, ahead: decided ? null : opts?.ahead ?? null,
      covers: (s) => covers(n, s), live: (s) => still(n, s), standing: typedNextFor })
    if (opts?.more) { ahead = true; typedAhead(opts.more, [n.tf], { showExtended: n.ext }) } else if (decided && ahead) typedAheadEnd({ chosen: true })
  }
  // the text held, or an arrow key chose a suggestion: named once its rows are here, from wherever they come (chart/soloTyped)
  const name = (list) => {
    const n = shown()
    if (!n) return
    const s = first(list, n)
    if (!s) { end(); return }
    top = s; center = _up(n.sym)
    if (asked === s) return
    asked = s
    nameTypedOn({ now }, s, () => still(n, s))
  }
  return {
    end,
    /** `own` (chart/useSoloSwitch `search`): what the search already told this cell, and the names. */
    search: (own) => ({
      onTypedIntent: (s, opts) => { own.onTypedIntent?.(s, opts); if (s) name([s]) },
      onTypedCandidates: (list, opts) => { own.onTypedCandidates?.(list, opts); if (list == null) end(opts?.selected === true); else name(list) },
      onTypedLocal: (list, opts) => { onTypedLocal(list, opts); own.onTypedLocal?.(list, opts) },
    }),
  }
}
