// app/src/components/chart/builder/studio/receiptAlert.js
//
// ⭐⭐ (2026-12-21) "SET AN ALERT" ON THE SAVE RECEIPT: which alert form to open for the indicator that was just saved.
// The form is the one the bell and the legend chip open (`IndicatorAlertPopover`); this only says WHERE it starts: on
// the saved indicator's own instance on this chart.
// ⛔ NO TARGET, NO BUTTON. Without a symbol the form does not open, and an indicator that was saved but is not on this
// chart has no instance to start from: the form would open on some other indicator, with a tick beside it.

/** The label of the receipt's button. */
export const SET_ALERT_LABEL = 'Set an alert'

/**
 * @param {object|null} receipt        the save receipt (`receipt.insight.defId` is the saved indicator)
 * @param {object[]} chartInstances    the instances this chart draws (`{instanceId, defId}`)
 * @param {string|null} sym            the chart's symbol
 * @returns {{instanceId: string}|null} the form's `initial`, or null when there is nothing to open it on
 */
export function receiptAlertTarget(receipt, chartInstances, sym) {
  const defId = receipt && receipt.insight && typeof receipt.insight.defId === 'string' ? receipt.insight.defId : null
  return alertTargetOf(defId, chartInstances, sym)
}

/**
 * ⭐ (2026-12-29) THE SAME ANSWER FOR ANY SAVED INDICATOR, BY ITS ID: the receipt offers "Set an alert" once, at the
 * moment of saving; the indicator's row in Your indicators asks this for one saved last month.
 * @returns {{instanceId: string}|null} null when it is not on this chart, or the chart has no symbol
 */
export function alertTargetOf(defId, chartInstances, sym) {
  if (typeof defId !== 'string' || !defId || !sym) return null
  const mine = (Array.isArray(chartInstances) ? chartInstances : [])
    .filter((i) => i && i.defId === defId && typeof i.instanceId === 'string' && i.instanceId)
  // the newest instance of it: the one a save just added
  return mine.length ? { instanceId: mine[mine.length - 1].instanceId } : null
}

/** What the row says when the form has nothing to open on. */
export const ALERT_NEEDS_CHART = 'Add it to this chart first: an alert watches the indicator as a chart draws it.'
