import { CHART_WIDGET_ID } from './drillBoardPrefs'

// The drill chart's extended hours follow the member's own chart (2026-12-10). Its board is seeded with a new chart tab's
// settings, whose default is extended hours ON, so it opened with them whatever the member's charts show, and an
// extended intraday chart cannot paint from the device's packs (regular hours only: barStore/prefetch deviceRefusalOf).
// Until the member sets the hours ON THIS CHART: then it is theirs (`opts.hoursOwn`, written with that change).
//
// ⛔ OPENING THE DRILL REWRITES NOTHING (drillBoardFidelity.test.js). The account's answer is laid over the board as it is
// SHOWN; the stored value stays. A stored OFF cannot be the seed's, so it is the member's and is kept; a stored ON with
// no mark cannot be told from the seed's and follows.

const isOwn = (o) => o?.hoursOwn === true || o?.settings?.extendedHoursShading === false

function mapChart(board, fn) {
  let changed = false
  const widgets = (board?.widgets || []).map((w) => {
    if (w.id !== CHART_WIDGET_ID) return w
    const opts = fn(w.opts || {})
    if (opts === w.opts) return w
    changed = true
    return { ...w, opts }
  })
  return changed ? { ...board, widgets } : board
}

const withHours = (o, on) => ({ ...o, settings: { ...o.settings, extendedHoursShading: on } })

/** The board as shown: its chart's extended hours are the account's, unless the member set them here. The same object
 *  when nothing differs. */
export function showAccountHours(board, accountOn) {
  return mapChart(board, (o) => (!o.settings || isOwn(o) || o.settings.extendedHoursShading === accountOn ? o : withHours(o, accountOn)))
}

/** A change to the shown board, before it is stored: hours set on this chart are the member's from now on; any other
 *  change leaves the stored hours as they were (the shown value came from the account, and is not theirs). */
export function keepHours(prev, next, accountOn) {
  const before = prev?.widgets?.find((w) => w.id === CHART_WIDGET_ID)?.opts || {}
  return mapChart(next, (o) => {
    if (!o.settings || o === before) return o
    if (isOwn(before) || o.settings.extendedHoursShading !== accountOn) return o.hoursOwn === true ? o : { ...o, hoursOwn: true }
    const stored = before.settings ? before.settings.extendedHoursShading : undefined
    return o.settings.extendedHoursShading === stored || stored === undefined ? o : withHours(o, stored)
  })
}
