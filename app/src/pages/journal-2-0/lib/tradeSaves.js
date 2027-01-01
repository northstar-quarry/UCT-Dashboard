// What a member changes on a closed trade, until the server has it. What went wrong with that on a trade's own page (2026-12-28): a save
// that ended after "Next trade" was written into the trade on screen by then; the answer to one tag, or a read of the trade that was on
// its way, took back the tag pressed right after it; and a note saved on the way out never reached the page's own copy, so coming back
// showed the old words and leaving again sent those over the new ones.
//
// `everywhere` is SWR's mutate for any address (useSWRConfig): what a save answers goes to the trade it was for, whichever page is open, and
// then the whole Journal reads again: the trade is in the log and in the numbers of every board.
//
// ⛔ A save that hangs lets the next one past after a while (lib/inLine.js), so answers can come in the wrong order. What was made LAST counts:
// it stays on the page, and when an older one is answered after it, it is sent once more, because the older one may have landed on top of it.
import { addReloadCheck } from '../../../lib/reloadHolds'
import { createLine } from './inLine'
import { invalidateJournal } from './invalidateJournal'
import { sendJson } from './sendJson'

let inLine = createLine()
const open = new Map()         // trade id -> { was, changes }: the trade as the server has it, and what the page shows on top of that, oldest first
const unsent = new Map()       // trade id -> { n, text, known, failed, both }: the note as last written, until the server has it; every version of it
                               // that is in these words already; whether sending it has failed before; whether they hold somebody else's too
const notes = new Map()        // trade id -> the note's save that is on its way
const stored = new Map()       // trade id -> { n, text }: the newest words of it that were saved from here
addReloadCheck(() => (unsent.size || open.size ? 'a trade being saved' : null))      // the page never reloads itself over these (lib/quietReload.js)
let made = 0                   // the notes in the order they were written

export const tradeUrl = (id) => `/api/j2/trades/${encodeURIComponent(id)}`
const put = (everywhere, id, change) => everywhere(tradeUrl(id), (cur) => (cur ? { ...cur, trade: change(cur.trade) } : cur), { revalidate: false })
// `keepalive`: the browser finishes it when the tab is closed. It carries 64 KB at most.
const send = (id, patch) => sendJson(tradeUrl(id), 'PATCH', patch, { keepalive: JSON.stringify(patch).length < 16000 })

/** The trade with what is still on its way to the server laid over it. The page reads its trade again after every save, and such a read
 *  can be older than the tag pressed since: the tag went off the page, and the next one pressed was saved without it. */
export function withOpenChanges(id, trade) {
  const at = trade && open.get(id)
  return at ? laid(trade, at.changes) : trade
}
const laid = (trade, changes) => Object.assign({}, trade, ...changes.map((c) => c.patch))

/** Saves a setup, a stop, the tags: on the page at once, then as the server worked it out. Answers whether it was saved; what was not is
 *  off the page again. */
export function saveTrade(id, patch, everywhere) {
  const at = open.get(id) || { was: null, changes: [] }
  open.set(id, at)
  const mine = { patch, saved: false }
  put(everywhere, id, (now) => { if (!at.changes.length) at.was = now; return { ...now, ...patch } })
  at.changes.push(mine)
  return inLine(id, async () => {
    let again = {}
    try {
      const was = await send(id, patch)
      const since = at.changes.slice(at.changes.indexOf(mine) + 1).filter((c) => c.saved)      // made after this one, and saved before it
      at.was = laid(was, since)
      again = Object.fromEntries(Object.entries(laid({}, since)).filter(([field]) => field in patch))
      mine.saved = true
    } catch (e) {
      console.error('[journal] a change to a trade was not saved', e)
      at.changes.splice(at.changes.indexOf(mine), 1)
    }
    while (at.changes[0]?.saved) at.changes.shift()      // one that got past an older one stays on top until that is answered as well
    if (!at.changes.length) open.delete(id)
    put(everywhere, id, () => laid(at.was, at.changes))
    if (Object.keys(again).length) saveTrade(id, again, everywhere)
    else if (at.changes.at(-1)?.saved !== false) invalidateJournal(everywhere)      // nothing newer is on its way. After a failure too: what the server has by now
    return mine.saved
  })
}

/** What was written as the note of a trade and has not reached the server, or null: on its way there, or it could not be saved. */
export const unsentNote = (id) => unsent.get(id)?.text ?? null
export const noteOnItsWay = (id) => notes.has(id)

const together = (above, below) => [above, below].filter(Boolean).join('\n\n')

/** What the note's box says once the note it was written on (`from`) has become `held`: that, or, with more typed (`text`) since, what was
 *  typed. ⛔ When `held` is `from` with somebody else's words above it, those stay above what was typed too: the box used to keep the typed
 *  words alone, and leaving it sent them over the others, right after the page had said that the note holds both. */
export function typedOn(held, from, text) {
  if (text === from) return held
  if (held === from) return text
  const above = from ? held.endsWith(`\n\n${from}`) && held.slice(0, -from.length - 2) : held
  return above ? together(above, text) : text
}

// Words that failed to save can be hours old when they are sent again, and the note may have been written on another device since. That is
// kept, and these go below it; so do the ones that were typed here in the meantime.
async function withWhatCameSince(id, mine) {
  const res = await fetch(tradeUrl(id), { credentials: 'include' })
  if (!res.ok) throw new Error(String(res.status))
  const theirs = (await res.json()).trade?.notes || ''
  if (mine.known.includes(theirs)) return
  mine.known.push(theirs)
  for (const one of new Set([mine, unsent.get(id) || mine])) {
    one.both ||= Boolean(theirs)
    one.text = together(theirs, one.text)
    mine.known.push(one.text)
  }
}

/** Saves the note. `was`: the note as the server had it when this was written; `from`: what the box held before it was typed into. The words
 *  stay here until the server has them, so the page that opens the trade next starts from them. Answers whether it was saved, or 'both' when
 *  it now also holds what was written elsewhere since. */
export function saveTradeNote(id, text, everywhere, was = '', from = unsent.get(id)?.text) {
  const before = unsent.get(id)
  const words = before ? typedOn(before.text, from, text) : text
  if (before?.text === words && notes.has(id)) return notes.get(id)
  const known = before?.known || [was]      // one list for all of them, so what one of them learns the next one knows
  known.push(words)
  const mine = { n: ++made, text: words, known, failed: Boolean(before?.failed), both: false }
  unsent.set(id, mine)
  const save = inLine(id, async () => {
    try {
      if (unsent.get(id) !== mine) return true      // newer words came while these waited: theirs is the save that counts
      if (mine.failed) await withWhatCameSince(id, mine)
      const sent = mine.text
      const saved = await send(id, { notes: sent })
      if (unsent.get(id) === mine) unsent.delete(id)
      const at = open.get(id)
      if (at) at.was = laid(saved, at.changes.filter((c) => c.saved))
      put(everywhere, id, () => laid(saved, at?.changes || []))
      const newer = stored.get(id)
      if (!(newer?.n > mine.n)) stored.set(id, { n: mine.n, text: sent })
      if (!unsent.has(id)) {
        if (newer?.n > mine.n) {
          unsent.set(id, { ...newer, known: [newer.text, sent], failed: true, both: false })      // it looks first what is there by now
          saveTradeNote(id, newer.text, everywhere)
        } else invalidateJournal(everywhere)
      }
      return mine.both ? 'both' : true
    } catch (e) {
      console.error('[journal] the note of a trade was not saved', e)
      if (unsent.get(id) === mine) mine.failed = true
      return !unsent.get(id)?.failed                // newer words may be saved by now, or on their way
    } finally {
      if (notes.get(id) === save) notes.delete(id)
    }
  })
  notes.set(id, save)
  return save
}

/** For tests: nothing written, nothing on its way. */
export function forgetTradeSaves() { for (const m of [open, unsent, notes, stored]) m.clear(); inLine = createLine() }
