// app/src/components/chart/pane/modifyDoor.js
//
// ⭐ THE MODIFY DOOR OF CHART SETTINGS (`definitionDoors.modify`), apart from the pane so its rules are tested as
// behaviour. With no words it opens the studio on the definition and Chart Settings closes, as it always did. With the
// inspector's plain words (`PlainWordsBar`) the studio opens on the definition and SENDS them, and Chart Settings
// closes ONLY when they were placed (`prefilled`): a refused open, or one that restored a kept conversation (or found
// the same one already open) instead, leaves the window open, the words in the bar, and the reason beside them
// (review of #3762, L9: the words were dropped silently).

export const NOT_OPENED = Object.freeze({ ok: false, reason: 'unavailable', prefilled: false, draft: false, editing: false })

/**
 * @param {object|null} api the toolbar's API (`openCreateIndicator`, `openCreateIndicatorFor`)
 * @param {string} defId
 * @param {{seed?: string}|null} opts
 * @param {Function} closeSettings
 * @returns {boolean|{ok, reason?, prefilled, draft, editing}} a boolean with no words (as before); the toolbar's
 *   structured answer with them
 */
export function modifyDefinition(api, defId, opts, closeSettings) {
  const seed = opts && typeof opts.seed === 'string' ? opts.seed.trim() : ''
  if (!seed) {
    closeSettings()
    try { return (api && api.openCreateIndicator && api.openCreateIndicator({ defId })) ?? false } catch { return false }
  }
  let res = NOT_OPENED
  try {
    res = (api && api.openCreateIndicatorFor && api.openCreateIndicatorFor({ defId, seed, send: true })) || NOT_OPENED
  } catch { res = NOT_OPENED }
  if (!res || typeof res !== 'object') res = NOT_OPENED
  if (res.ok && res.prefilled) closeSettings()
  return res
}

/** Why the bar's words were not sent, in the member's words, or null when they were. */
export function plainWordsNotSent(res) {
  if (res === true || (res && typeof res === 'object' && res.ok && res.prefilled)) return null
  if (res && typeof res === 'object' && res.ok) {
    return res.draft
      ? 'Your kept conversation about this indicator opened instead, behind this window, so these words were not sent. Close this window and send them there.'
      : 'A conversation about this indicator is already open, behind this window, so these words were not sent. Close this window and send them there.'
  }
  const reason = res && typeof res === 'object' ? res.reason : null
  if (reason === 'access') return 'Changing an indicator by asking is not open on this account, so these words were not sent.'
  if (reason === 'readonly') return 'Indicators cannot be changed from this chart, so these words were not sent.'
  if (reason === 'unknown-definition') return 'This indicator is no longer on this chart, so these words were not sent.'
  return 'The UCT Agent could not be opened here, so these words were not sent. Try again.'
}
