// A row of "Recent trades" is one trade, so pressing it opens that trade. The answer a board draws names no trade (a frozen
// copy of a widget can be shared, so ids are kept out of it): the trade is asked for when its row is pressed.
import { drillBuilt } from '../lib/builtWidgets'
import { measuresOf } from '../components/notebook/widgets/builtViews/builtModel'
import { closedHref } from '../lib/tradeLinks'

/** Whether each row this draws is one closed trade. */
export const isTradeList = p => p?.view === 'list' && p.sourceKey === 'closed_trades' && !p.def?.split && Array.isArray(p.rows)

// Two trades in one symbol on one day are told apart by what the row says they made.
const CENT = 0.01
const sameResult = (trade, row, ms) => ms.every((m, k) => {
  const said = row?.[`v${k + 1}`]
  const had = { net_pnl: trade.net, total_r: trade.r }[m.key]
  return typeof said !== 'number' || typeof had !== 'number' || Math.abs(said - had) < CENT
})

/** Where the trade behind one row opens (a share trade's page, an option trade's window), or null: it could not be read, or more
 *  than one trade fits the row. */
export async function tradeOfRow(params, cell, row) {
  let got = null
  try { got = await drillBuilt(params, cell) } catch { /* not read: the row opens its panel, which says so */ }
  const trades = got?.ok && Array.isArray(got.data?.rows) ? got.data.rows.filter(closedHref) : []
  const mine = trades.length > 1 ? trades.filter(r => sameResult(r, row, measuresOf(params))) : trades
  return mine.length === 1 ? closedHref(mine[0]) : null
}
