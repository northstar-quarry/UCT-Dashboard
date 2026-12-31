/** The words of "Checklist from my winners" (ChecklistFromWinners.jsx). */
import { plural } from '../analytics/partWords'

export const TITLE = 'What your best trades share'
export const TOO_FEW_TEXT = 'Log at least 10 winning share trades, and this suggests checklist items from the feelings you tag on them.'
export const ADDED_TEXT = 'Added. It will show in your pre-entry checklist.'
export const CREATE_FAILED_TEXT = 'The rule could not be saved. Your words are still here: try again.'
export const MARK_FAILED_TEXT = "Added the rule, but couldn't mark it for before entry."
/** The start of the sentence when the mark can never land; editRule's own reason follows it. */
export const MARK_GONE_PREFIX = "Added the rule, but couldn't mark it for before entry."
export const PENDING_MARK_TEXT = "You added this rule, but it isn't on your pre-entry checklist yet."
export const NONE_TEXT = 'No feeling stands out on your best trades right now.'
export const NO_REST_TEXT = 'Every closed share trade you have is among your best, so there is nothing to compare them with yet.'
/** Final fix I3: the server's `restSample` is too few (sample_size), so it made no comparison. */
export const TOO_FEW_REST_TEXT = 'There are too few other trades to compare your best trades with yet.'
export const NO_ACCOUNT_TEXT = 'Choose one account to add these to its checklist.'

/** `On 9 of your 20 best trades, on 1 of 31 others`: BOTH counts, always (final fix I3). */
export function shareLine(suggestion, bestCount, restCount) {
  return `On ${suggestion.evidence?.length || 0} of your ${bestCount} best trades, on ${suggestion.othersTagged ?? 0} of ${plural(restCount, 'other')}`
}
