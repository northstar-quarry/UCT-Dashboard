// Its group today: how the stocks in the same business as a stock are moving (the server's its_group). Every stock is in one
// group, its UCT theme or its industry, and the numbers speak of exactly the stocks on the list that the group's name opens.

/** What a row says about its group (`groupOf` reads them). */
export const GROUP_FIELDS = ['group_name', 'group_chg_1d', 'group_n', 'group_up', 'group_down']
/** The order that puts each group's stocks together: its place among the groups rising together. */
export const BY_GROUP = 'group_place_1d'
export const inGroups = (sort, rank) => !rank && sort?.key === BY_GROUP
/** What a row stands under in that order. The stocks after the last rising group are each of another one: they share a heading. */
export const APART = 'Not in a rising group'
export const headOf = row => (row[BY_GROUP] ? row.group_name : APART)

/** { name, chg, said: "5 of 5 down" }, or null for a stock without a group. */
export function groupOf(row) {
  const { group_name: name, group_chg_1d: chg, group_n: n, group_up: up, group_down: down } = row || {}
  if (!name || !Number.isFinite(chg) || !(n > 0)) return null
  return { name, chg, said: chg < 0 ? `${down} of ${n} down` : `${up} of ${n} up` }
}

// ⛔ The stocks a group is measured on, as the server has them (its_group.COUNTS, held by tests/test_screener_its_group.py):
// with any others the list would not be the "5 of 5" its name was pressed for.
const COUNTS = [{ key: 'price', op: 'gte', min: 5 }, { key: 'dollar_vol_30d', op: 'gte', min: 10000000 }, { key: 'security_type', op: 'not_in', values: ['ETF'] }]
/** The screen of one group's stocks, the strongest first. */
export const groupSpec = name => ({ filters: [{ key: 'group_name', op: 'in', values: [name] }, ...COUNTS], sort: { key: 'chg_pct_1d', dir: 'desc' } })
