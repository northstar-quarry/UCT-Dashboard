/**
 * The setup of an option trade, picked on its row in the trade log or in its window. (A share trade's is saved by tradeSaves.js.)
 * It stands at once wherever the trade is listed, and is put back when it could not be saved.
 *
 * Every number by setup counts option trades, and a broker's arrive without one. Until 2026-12-30 nothing could give them one.
 */
import { invalidateJournal } from './invalidateJournal'
import { sendJson } from './sendJson'

const LIST = '/api/j2/options'
const isList = (key) => typeof key === 'string' && key.split('?')[0] === LIST

/** `mutate` is SWR's for every key (useSWRConfig); `trade` a row of optionClosedToRow. Throws when it was not saved. */
export async function saveOptionSetup(mutate, trade, setup) {
  const write = (to, when = () => true) => mutate(isList, (cur) => (cur?.strategies
    ? { ...cur, strategies: cur.strategies.map((s) => (s.id === trade.id && when(s) ? { ...s, setup: to } : s)) } : cur), { revalidate: false })
  write(setup)
  try {
    await sendJson(`${LIST}/${encodeURIComponent(trade.id)}`, 'PUT', { setup })
  } catch (e) {
    write(trade.setup ?? null, (s) => s.setup === setup)      // another one picked since stays
    throw e
  }
  invalidateJournal(mutate)
}
