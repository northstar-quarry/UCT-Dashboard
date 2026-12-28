// Notebook widgets phase 2, wave 11 (Task 11.16): what there is to know about one library item, in its preview.
//
// One block, read by every preview of the Template library (an outline's, a style's, a page layout's, an official
// template's), so an item's words are decided once:
//   * one line: who shared it, its trading style or category, "Used by <n> traders" (or "New" for an item nobody has
//     used yet: no zeros, W9-R7), "Updated <Mon D>", and the Helpful count, only once somebody found it helpful;
//   * "Contains: <names>" (at most four, then "and <n> more");
//   * the credit for a viewer's own copy, exactly as the server wrote it (W11-R7, W11-R24: nothing here builds one);
//   * on a template that holds a widget, routine or tracker: "Fills in with your own data when you make a note."
// ⛔ Every value is the server's summary field (`contains`, `usedBy`, `updatedAt`, `helpfulCount`, `credit`,
//    `author`); a list card never asks for a preview with the member's data (`preview-mine` is the detail's only).
// ⛔ LAZY. Imported only by lazy chunks (the Template library, the New note window's library rows).
import { tradingStyleLabel } from '../../../lib/styleLibrary'
import { categoryLabel } from '../../../lib/templateGallery'
import p from './parts.module.css'

export const FILLS_SENTENCE = 'Fills in with your own data when you make a note.'
export const NEW_WORDS = 'New'
export const CONTAINS_MAX = 4

/** The word for a listed item type. */
const TYPE_WORDS = Object.freeze({
  style: 'Template',
  outline: 'Template',
  page_layout: 'Page layout',
  widget_definition: 'Widget',
  routine: 'Routine',
  tracker: 'Tracker',
})

/** The adoption sheet's kind for a listed tool type (`openAdoptSheet({kind})`); a template is 'template'. */
export const ADOPT_KIND = Object.freeze({ widget_definition: 'widget', routine: 'routine', tracker: 'tracker' })

const text = (v) => (typeof v === 'string' ? v.trim() : '')
const count = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.floor(v) : 0)

export function typeWords(itemType) {
  return TYPE_WORDS[itemType || 'outline'] || ''
}

/** Who shared it: "by UCT", "by <name>"; '' when the item names nobody. */
export function sharedBy(item) {
  const author = item?.firm ? 'UCT' : text(item?.author)
  return author ? `by ${author}` : ''
}

/** "Used by 3 traders" / "Used by 1 trader", and "New" when nobody has (a 0 is never shown). */
export function usedByWords(n) {
  const k = count(n)
  if (k < 1) return NEW_WORDS
  return k === 1 ? 'Used by 1 trader' : `Used by ${k} traders`
}

/** "Contains: A, B, C, D and 2 more" (at most four names); '' when the item names none. */
export function containsWords(names) {
  const list = (Array.isArray(names) ? names : []).map(text).filter(Boolean)
  if (!list.length) return ''
  const shown = list.slice(0, CONTAINS_MAX).join(', ')
  const rest = list.length - CONTAINS_MAX
  return `Contains: ${rest > 0 ? `${shown} and ${rest} more` : shown}`
}

/** "Updated Oct 3" (the US Eastern day); '' when the stamp is missing or unreadable. A stamp without a zone is UTC,
 *  as the server writes it (`datetime.utcnow().isoformat()`), the client rule of ruling W11-R15. */
export function updatedWords(stamp) {
  const raw = text(stamp)
  if (!raw) return ''
  // A bare day ("2026-10-03") is that day, whatever the zone; an instant is read on the Eastern clock.
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(raw)
  const zoned = dateOnly || /([zZ]|[+-]\d{2}:?\d{2})$/.test(raw) ? raw : `${raw}Z`
  const t = Date.parse(zoned)
  if (!Number.isFinite(t)) return ''
  const timeZone = dateOnly ? 'UTC' : 'America/New_York'
  const day = new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone })
  return `Updated ${day}`
}

/** "5 found this helpful", only from 1 up. */
export function helpfulWords(n) {
  const k = count(n)
  return k >= 1 ? `${k} found this helpful` : ''
}

/** The one line a card shows: what the item is for; without a description, what it is and who shared it. */
export function cardLine(item) {
  return text(item?.description) || [typeWords(item?.itemType), sharedBy(item)].filter(Boolean).join(' ')
}

/** @param item a listed item (the gallery's `_summary`, plus the Template library's `contains`) */
export default function LibraryCardFacts({ item }) {
  const contains = containsWords(item?.contains)
  const meta = [
    sharedBy(item), tradingStyleLabel(item?.tradingStyle) || (item?.category ? categoryLabel(item.category) : ''),
    usedByWords(item?.usedBy), updatedWords(item?.updatedAt), helpfulWords(item?.helpfulCount),
  ].filter(Boolean).join(' · ')
  const credit = text(item?.credit)
  return (
    <div className={p.facts} data-library-facts="">
      {text(item?.description) && <p className={p.factsLead}>{text(item.description)}</p>}
      <p className={p.note} data-used-by="">{meta}</p>
      {contains && <p className={p.note} data-contains="">{contains}</p>}
      {credit && <p className={p.note} data-credit="">{credit}</p>}
      {typeWords(item?.itemType) === 'Template' && contains && <p className={p.note}>{FILLS_SENTENCE}</p>}
    </div>
  )
}
