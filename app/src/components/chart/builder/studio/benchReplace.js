// app/src/components/chart/builder/studio/benchReplace.js
//
// ─── ⭐⭐ A SCRIPT THAT TOOK A SAVED FORMULA'S PLACE, ADDED TO THE CHART (2026-12-22, rig idea M009) ───
//
// THE GAP. A member edits a SAVED formula indicator and asks for a change a formula cannot hold. The door writes the
// indicator again as a script (`replaces_bench`), and the dock draws it in the formula's place
// (`authoringState.scriptTakesBench`, `previewChannel.installPreview({ replaces })`). "Add to chart" then saved the
// script as a new indicator and ADDED it, so the chart drew the saved formula and the script written to replace it.
//
// THE RULE, the one "write it in Pine" already follows (`engine/instanceSwap.swapInstances`, 2026-12-12): the script is
// saved as an indicator of its own and takes the formula's place ON THIS CHART: its pane slot and height, its side of
// the candles, whether it is hidden. ⛔ NOTHING IN THE LIBRARY IS TOUCHED: the saved formula keeps its id, its versions
// and its place on every other chart, and "Indicators" adds it back here with one press. ⛔ Not when one of the
// formula's instances hosts another indicator (removing the host would cut the guest loose): then the script is added
// beside it and that is said, exactly as the preview draws both then (`chartPreview.withPreviewInstance`).
import * as engineRegistry from '../../engine/nativeRegistry'
import { isOnChart, swapInstances } from '../../engine/instanceSwap'
import { hostsAGuest } from './chartPreview'

/** (2026-12-22) under a script the door wrote in the formula's place, once it is the one drawn (`scriptTakesBench`): the
 *  dock's card and the builder's own Describe box (`ConverseBox`) say the same. */
export const TOOK_PLACE_NOTE = 'It is drawn on your chart now in place of your indicator. Nothing is added until you say so, and Undo brings the original back.'
const called = (name) => (name ? `“${name}”` : null)
/** Said on the receipt when the saved indicator left this chart for the script. */
export const tookPlaceLine = (name) => `It took the place of ${called(name) || 'your indicator'} on this chart. ${called(name) || 'That one'} is still in your indicators.`
/** Said when it could not: another indicator reads the saved one. */
export const BOTH_STAY_LINE = 'Your original indicator is still on this chart too, because another indicator there reads it. Remove it from Indicators when you are ready.'

/**
 * Put the stored script `storedDoc` on the chart IN PLACE OF the saved definition `fromDefId`. Pure over `settings`.
 * @returns null when there is nothing to take the place of here (the caller adds it as always: `attachConversation`),
 *   `{kept: 'guest'}` when the saved one must stay (the caller adds beside it and says `BOTH_STAY_LINE`),
 *   else `{settings, outcomes}`: the next settings and what to say on the receipt.
 */
export function attachInPlaceOf({ storedDoc, fromDefId, name = null, settings, registry = engineRegistry }) {
  if (!settings || !storedDoc || typeof fromDefId !== 'string' || !isOnChart(settings, fromDefId)) return null
  const list = settings.indicatorInstances
  const ids = new Set(list.filter((i) => i && i.defId === fromDefId).map((i) => i.instanceId))
  if (hostsAGuest(list, ids)) return { kept: 'guest' }
  const { installed, errors } = registry.installUserDefinitions([storedDoc])
  if (errors.length || installed.length !== 1) return null
  const next = swapInstances(settings, fromDefId, installed[0].id, registry)
  if (next === settings) return null
  return { settings: next, outcomes: [{ kind: 'chart', ok: true, text: tookPlaceLine(name) }] }
}
