/**
 * The setup of a closed trade, picked on its row in the trade log or in the window of an option trade. (On a share trade's own page
 * tradeSaves.js saves it.) It stands at once wherever the trade is listed; one that could not be saved gives way to the last that was.
 *
 * Every number by setup counts option trades, and a broker's arrive without one. Until 2026-12-30 nothing could give them one.
 * ⛔ Two picks right after each other go one after the other (inLine.js): sent side by side, the first could be the one that stays.
 */
import { createLine } from './inLine'
import { invalidateJournal } from './invalidateJournal'
import { sendJson } from './sendJson'

const inLine = createLine()
const open = new Map()      // the address of a trade -> { had, savedAs, newest, left }, while a pick of it is on its way. `had`: the last one saved

/** `mutate`: SWR's for every key (useSWRConfig). `trade`: its row, with the setup it has now. Answers `{ saved, setup }`: false when this
 *  pick could not be saved and no newer one was made, and the setup the trade has. */
export function saveSetup(mutate, trade, setup) {
  const [list, rows, method] = trade.isOption ? ['/api/j2/options', 'strategies', 'PUT'] : ['/api/j2/trades', 'trades', 'PATCH']
  const url = `${list}/${encodeURIComponent(trade.id)}`
  const send = (what) => sendJson(url, method, { setup: what }, { keepalive: true })      // finished even when the tab is closed
  const isList = (key) => typeof key === 'string' && key.split('?')[0] === list
  const show = (what) => mutate(isList, (cur) => (cur?.[rows]
    ? { ...cur, [rows]: cur[rows].map((t) => (t.id === trade.id ? { ...t, setup: what } : t)) } : cur), { revalidate: false })
  const at = open.get(url) || { had: trade.setup ?? null, savedAs: 0, newest: 0, left: 0 }
  open.set(url, at)
  const mine = ++at.newest
  at.left += 1
  show(setup)
  return inLine(url, async () => {
    let saved = true
    try {
      await send(setup)
      if (mine > at.savedAs) Object.assign(at, { had: setup, savedAs: mine })
      else await send(at.had)      // answered after a newer one was saved: it may have landed on top of it
    } catch (e) {
      console.error('[journal] the setup of a trade was not saved', e)
      saved = mine < at.newest
      if (!saved) show(at.had)
    }
    at.left -= 1
    if (!at.left) {
      open.delete(url)
      invalidateJournal(mutate)      // every number by setup
    }
    return { saved, setup: at.had }
  })
}
