// What a member changes on a closed trade, until the server has it. Three things went wrong with that on a trade's own page (2026-12-28):
// a save that ended after "Next trade" was written into the trade on screen by then; the answer to one tag took back the tag pressed
// right after it; and a note saved on the way out never reached the page's own copy, so coming back showed the old words and leaving
// again sent those over the new ones.
//
// `write` is SWR's mutate for any address (useSWRConfig): what a save answers goes to the trade it was for, whichever page is open.
import { createLine } from './inLine'
import { sendJson } from './sendJson'

const inLine = createLine()
const open = new Map()         // trade id -> { was, changes }: the trade as the server has it, and what the page shows on top of that
const unsent = new Map()       // trade id -> the note as last written, until the server has it
const notes = new Map()        // trade id -> the note's save that is on its way

export const tradeUrl = (id) => `/api/j2/trades/${encodeURIComponent(id)}`
const put = (write, id, change) => write(tradeUrl(id), (cur) => (cur ? { ...cur, trade: change(cur.trade) } : cur), { revalidate: false })
const send = (id, patch) => sendJson(tradeUrl(id), 'PATCH', patch)

/** Saves a setup, a stop, the tags: on the page at once, then as the server worked it out. Answers whether it was saved; what was not is
 *  off the page again. */
export function saveTrade(id, patch, write) {
  const at = open.get(id) || { was: null, changes: [] }
  open.set(id, at)
  put(write, id, (now) => { if (!at.changes.length) at.was = now; return { ...now, ...patch } })
  at.changes.push(patch)
  const answered = (was) => {
    at.was = was
    at.changes.splice(at.changes.indexOf(patch), 1)
    if (!at.changes.length) open.delete(id)
    put(write, id, () => Object.assign({}, at.was, ...at.changes))
  }
  return inLine(id, async () => {
    try {
      answered(await send(id, patch))
      return true
    } catch (e) {
      console.error('[journal] a change to a trade was not saved', e)
      answered(at.was)
      if (!at.changes.length) write(tradeUrl(id))      // and what the server has by now
      return false
    }
  })
}

/** What was written as the note of a trade and has not reached the server, or null. */
export const unsentNote = (id) => unsent.get(id) ?? null

/** Saves the note. The words stay here until the server has them, so the page that opens the trade next starts from them. */
export function saveTradeNote(id, text, write) {
  if (unsent.get(id) === text && notes.has(id)) return notes.get(id)
  unsent.set(id, text)
  const mine = inLine(id, async () => {
    try {
      if (unsent.get(id) !== text) return true      // newer words came while these waited: theirs is the save that counts
      const saved = await send(id, { notes: text })
      if (unsent.get(id) === text) unsent.delete(id)
      const at = open.get(id)
      if (at) at.was = saved
      put(write, id, () => Object.assign({}, saved, ...(at?.changes || [])))
      return true
    } catch (e) {
      console.error('[journal] the note of a trade was not saved', e)
      return false
    } finally {
      if (notes.get(id) === mine) notes.delete(id)
    }
  })
  notes.set(id, mine)
  return mine
}

/** For tests: nothing written, nothing on its way. */
export function forgetTradeSaves() { for (const m of [open, unsent, notes]) m.clear() }
