// app/src/components/chart/pressGroup.js
//
// ⭐ (2026-12-28, the chart-speed sprint) A PRESS THAT SENDS A GROUP OF CHARTS TO A TICKER, THE ONE WAY: taken out of the Charts page's setGroupSym as it
// was, so the other screens can make the same call and a change to the press is made here once.
//   1. a swap still waiting to be written is written first (createAheadWrites settleBefore), so the charts decide on what they show;
//   2. the group decides in this task, and every chart of it swaps its layers, or none (hooks/handoffGroups beginGroupSwitch `swap`);
//   3. the host's own `write` runs: after the frame that shows a swap, else now (createAheadWrites commit). The latest press wins.
//
// ⛔ THE SYMBOL THE GROUP SHOWS is what a press is compared with (`ahead.showing`: a swap's write may still be waiting), never the store's: a press back
// to the symbol React still holds is a switch too.
import { flushSync } from 'react-dom'
import { beginGroupSwitch, chartGroupKey } from '../../hooks/handoffGroups'

/**
 * @param {object} ahead     the host's waiting writes (pages/charts/groupSymsStore.js createAheadWrites), made on the store `scope`
 * @param {object} scope     the identity the group's charts registered under: the store of the groups' symbols
 * @param {string} color     the group
 * @param {string|null} sym
 * @param {() => void} write the host's own change: its store, its save, its address
 * @param {object} [o]
 * @param {boolean} [o.repeat]       the host announced this very symbol last: no decision, and nothing at all while its write is on its way
 * @param {() => void} [o.onDecided] runs between the decision and the write
 * The rest of `o` goes to beginGroupSwitch.
 * @returns 'applied' (swapped; `write` waits for the frame), true, false, or null (nothing done)
 */
export function pressGroup(ahead, scope, color, sym, write, { repeat = false, onDecided = null, ...how } = {}) {
  if (repeat && ahead.pending(color) === sym) return null
  ahead.settleBefore(color, sym, flushSync)
  const decided = !repeat && ahead.showing(color) !== sym ? beginGroupSwitch(scope, chartGroupKey(color), sym, { swap: true, ...how }) : false
  onDecided?.()
  ahead.commit(color, sym, decided, write)
  return decided
}
