// Its group today: how the stocks in the same business as a stock are moving (the server's its_group). Every stock is in one
// group, its UCT theme or its industry, and the numbers speak of exactly the stocks on the list that the group's name opens.
import { sessionWeekday } from './dates'

/** What a row says about its group (`groupOf` reads them). */
export const GROUP_FIELDS = ['group_name', 'group_chg_1d', 'group_n', 'group_up', 'group_down']
/** The orders that stand a list under its groups (the server's IN_GROUPS), and the one heading of the stocks at their end: they
 *  have no group, or it is not one of those rising together. */
const APART = { group_chg_1d: 'No group', group_place_1d: 'Not in a rising group' }
/** The order's key when a list is in one of them (`by`: rsScreens.sortOf), else null. */
export const inGroups = by => (APART[by?.key] ? by.key : null)
/** { name, group } a row stands under in the order `by`; `group` as `groupOf`. */
export const headOf = (row, by) => (Number.isFinite(row[by]) ? { name: row.group_name, group: groupOf(row) } : { name: APART[by], group: null })

/** { name, chg, said: "5 of 5 down" }, or null for a stock without a group. */
export function groupOf(row) {
  const { group_name: name, group_chg_1d: chg, group_n: n, group_up: up, group_down: down } = row || {}
  if (!name || !Number.isFinite(chg) || !(n > 0)) return null
  return { name, chg, said: chg < 0 ? `${down} of ${n} down` : `${up} of ${n} up` }
}

/** "Mon" while the groups' numbers are still the last session's: until the open the server has no other, and the prices
 *  beside them move already ("19 of 20 up" over a list of falling stocks). Null once they are today's. */
export const groupDay = answer => (answer?.snapshot?.live?.state === 'nightly' ? sessionWeekday(answer.snapshot_date) : null)

// ⛔ The stocks a group is measured on, as the server has them (its_group.COUNTS, held by tests/test_screener_its_group.py):
// with any others the list would not be the "5 of 5" its name was pressed for.
const COUNTS = [{ key: 'price', op: 'gte', min: 5 }, { key: 'dollar_vol_30d', op: 'gte', min: 10000000 }, { key: 'security_type', op: 'not_in', values: ['ETF'] }]
/** The screen of one group's stocks, the strongest first. */
export const groupSpec = name => ({ filters: [{ key: 'group_name', op: 'in', values: [name] }, ...COUNTS], sort: { key: 'chg_pct_1d', dir: 'desc' } })
