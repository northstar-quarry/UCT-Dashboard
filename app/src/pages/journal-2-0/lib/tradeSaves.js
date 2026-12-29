// What a member changes on a closed trade, until the server has it. What went wrong with that on a trade's own page (2026-12-28): a save
// that ended after "Next trade" was written into the trade on screen by then; the answer to one tag, or a read of the trade that was on
// its way, took back the tag pressed right after it; and a note saved on the way out never reached the page's own copy, so coming back
// showed the old words and leaving again sent those over the new ones.
//
// `everywhere` is SWR's mutate for any address (useSWRConfig): what a save answers goes to the trade it was for, whichever page is open, and
// then the whole Journal reads again: the trade is in the log and in the numbers of every board.
import { createLine } from './inLine'
import { invalidateJournal } from './invalidateJournal'
import { sendJson } from './sendJson'

let inLine = createLine()
const open = new Map()         // trade id -> { was, changes }: the trade as the server has it, and what the page shows on top of that
const unsent = new Map()       // trade id -> { text, ours, failed }: the note as last written, until the server has it; every version of it the
                               // server may hold from here; whether sending it has failed before
const notes = new Map()        // trade id -> the note's save that is on its way

export const tradeUrl = (id) => `/api/j2/trades/${encodeURIComponent(id)}`
const put = (everywhere, id, change) => everywhere(tradeUrl(id), (cur) => (cur ? { ...cur, trade: change(cur.trade) } : cur), { revalidate: false })
// `keepalive`: the browser finishes it when the tab is closed. It carries 64 KB at most.
const send = (id, patch) => sendJson(tradeUrl(id), 'PATCH', patch, { keepalive: JSON.stringify(patch).length < 16000 })

/** The trade with what is still on its way to the server laid over it. The page reads its trade again after every save, and such a read
 *  can be older than the tag pressed since: the tag went off the page, and the next one pressed was saved without it. */
export function withOpenChanges(id, trade) {
  const at = trade && open.get(id)
  return at ? Object.assign({}, trade, ...at.changes) : trade
}

/** Saves a setup, a stop, the tags: on the page at once, then as the server worked it out. Answers whether it was saved; what was not is
 *  off the page again. */
export function saveTrade(id, patch, everywhere) {
  const at = open.get(id) || { was: null, changes: [] }
  open.set(id, at)
  put(everywhere, id, (now) => { if (!at.changes.length) at.was = now; return { ...now, ...patch } })
  at.changes.push(patch)
  const answered = (was) => {
    at.was = was
    at.changes.splice(at.changes.indexOf(patch), 1)
    if (!at.changes.length) open.delete(id)
    put(everywhere, id, () => Object.assign({}, at.was, ...at.changes))
  }
  return inLine(id, async () => {
    let saved = true
    try { answered(await send(id, patch)) } catch (e) {
      console.error('[journal] a change to a trade was not saved', e)
      answered(at.was)
      saved = false
    }
    if (!at.changes.length) invalidateJournal(everywhere)      // after a failure too: what the server has by now
    return saved
  })
}

/** What was written as the note of a trade and has not reached the server, or null: on its way there, or it could not be saved. */
export const unsentNote = (id) => unsent.get(id)?.text ?? null
export const noteOnItsWay = (id) => notes.has(id)

// Words that failed to save can be hours old when they are sent again, and the note may have been written on another device since. That is
// kept, and these go below it.
async function withWhatCameSince(id, mine) {
  const res = await fetch(tradeUrl(id), { credentials: 'include' })
  if (!res.ok) throw new Error(String(res.status))
  const theirs = (await res.json()).trade?.notes || ''
  return mine.ours.includes(theirs) ? mine.text : [theirs, mine.text].filter(Boolean).join('\n\n')
}

/** Saves the note. `stored`: the note as the server had it when this was written. The words stay here until the server has them, so the
 *  page that opens the trade next starts from them. Answers whether it was saved, or 'both' when it now also holds what was written
 *  elsewhere since. */
export function saveTradeNote(id, text, everywhere, stored = '') {
  const before = unsent.get(id)
  if (before?.text === text && notes.has(id)) return notes.get(id)
  const mine = { text, ours: [...(before?.ours || [stored]), text], failed: Boolean(before?.failed) }
  unsent.set(id, mine)
  const save = inLine(id, async () => {
    try {
      if (unsent.get(id) !== mine) return true      // newer words came while these waited: theirs is the save that counts
      const words = mine.failed ? await withWhatCameSince(id, mine) : text
      const saved = await send(id, { notes: words })
      const newer = unsent.get(id)
      if (newer === mine) unsent.delete(id)
      else if (newer) Object.assign(newer, { ours: [...newer.ours, words], failed: false })
      const at = open.get(id)
      if (at) at.was = saved
      put(everywhere, id, () => Object.assign({}, saved, ...(at?.changes || [])))
      if (!newer || newer === mine) invalidateJournal(everywhere)
      return words === text ? true : 'both'
    } catch (e) {
      console.error('[journal] the note of a trade was not saved', e)
      mine.failed = true
      return false
    } finally {
      if (notes.get(id) === save) notes.delete(id)
    }
  })
  notes.set(id, save)
  return save
}

/** For tests: nothing written, nothing on its way. */
export function forgetTradeSaves() { for (const m of [open, unsent, notes]) m.clear(); inLine = createLine() }
