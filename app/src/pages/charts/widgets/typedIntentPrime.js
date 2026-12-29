// app/src/pages/charts/widgets/typedIntentPrime.js — a typed ticker's device reads, started when the typed text settles.
//
// ⭐ (2026-11-23, the typed ticker; owner's bar: under 40 ms from key press to pixels for every stock) A ticker picked in
// a list paints in the key task: the list's own warms have already read its rows from the on-device store, so the
// press's device read (handoffGroups.primeGroup, called by the board's setGroupSym) lands synchronously from the device
// client's recently-read cache, every linked chart can show it now, and the group takes ONE render (the decision). A
// TYPED ticker's device read started only in the Enter task, landed after it, and the linked group took the round: a
// second render after the worker's answer (measured: Enter to both charts drawn ~20 ms slower than a list jump, with
// the bars already on the device).
// So when the typed text SETTLES (SymbolSearch TYPED_INTENT_SETTLE_MS: the moment the chart's own typed warm already
// runs, never per keystroke), the chart's host starts the SAME reads now: primeGroup for this chart's board and colour,
// i.e. every chart of the linked group, each on the key its own switch reads, each latest-only (useSymbolHandoff's
// member prime). By Enter the copies are in the store and the client's cache, and Enter can show the typed ticker in its
// own task, exactly as a list pick does.
// ⛔ IT DECIDES NOTHING AND SHOWS NOTHING: no decision, no group symbol, no settle-clock request, no network (device
// reads only: with the device store off the member prime does nothing). What Enter selects is unchanged.
import { chartGroupKey, primeGroupNow, tailGroup } from '../../../hooks/handoffGroups'
import { batchDeviceReads } from '../../../data/deviceStore/readSchedule'

/** Start the linked group's device reads for `sym` (the settled typed text) on board `scope` (its groupSymsStore),
 *  colour `color` (ChartWidget's active colour). No board, colour or symbol: nothing. Never throws.
 *  ⭐ (2026-12-17, handoffGroups.primeGroupNow) Every chart's read leaves NOW, never behind the read it still has in flight
 *  for an older text (the slow-PC sweeps: the linked chart's read of the decided name left after the prefix's had landed),
 *  and the returned promise settles once every one of them has (the device lane waits for it before it names a decided
 *  text: ChartPane / ../../../components/chart/typedLocal `linkedRead`). Undefined when nothing was read. */
export function primeTypedIntent(scope, color, sym) {
  if (!scope || !color || !sym) return undefined
  // ⭐ (2026-12-23, data/deviceStore/readSchedule) ...in ONE worker message for the whole group, not one per chart
  try { return batchDeviceReads(() => primeGroupNow(scope, chartGroupKey(color), String(sym))) } catch { return undefined }
}

/** ⭐ (2026-12-14) ...and, for a typed text that IS a ticker (ChartPane's exact lane), the linked group's switch tails
 *  (handoffGroups.tailGroup: each chart's key, a copy behind the clock only, in a running session; prefetch.tailAhead).
 *  Decides nothing, shows nothing. No board, colour or symbol: nothing. Never throws.
 *  `guess`: the ticker the text is most likely on its way to: the group's charts go on the live stream only. */
export function tailTypedIntent(scope, color, sym, guess = false) {
  if (!scope || !color || !sym) return
  try { tailGroup(scope, chartGroupKey(color), String(sym), guess) } catch { /* a warm only */ }
}
