// What an account trades: shares and options, or one of the two (Account settings, "This account trades"). What it leaves out is
// hidden from the lists, never deleted, and a hidden trade still counts in every result, as in the account's balance. With All accounts chosen every row goes by the account it is in: the settings at hand are then the first
// account's, and "Options only" there hid the shares of all the others (2026-12-28). The same rule for the file: trade_log.py.
const of = (x) => x?.tradingMode ?? 'both'

/** `{ mode, showsShare(row), showsOption(row) }`. `mode`: 'both', 'shares' or 'options', what is on offer as a whole. `accounts`: all of
 *  them while All accounts is chosen, else null. */
export function tradingMode(settings, accounts = null) {
  const each = new Map((accounts || []).map((a) => [a.id, of(a)]))
  const kinds = new Set(each.size ? each.values() : [of(settings)])
  const mode = kinds.size === 1 ? [...kinds][0] : 'both'
  const modeOf = (row) => each.get(row?.accountId) ?? mode
  return { mode, showsShare: (row) => modeOf(row) !== 'options', showsOption: (row) => modeOf(row) !== 'shares' }
}

/** The account a new trade goes to while no single one is chosen: the first that shows its kind, 'share' or 'option'. In any other it
 *  would be hidden the moment it is saved. */
export const accountForNew = (kind, accounts) => accounts?.find((a) => of(a) !== (kind === 'option' ? 'shares' : 'options')) ?? accounts?.[0] ?? null

/** The rows that are shown: the very same list where none is left out. */
export const keepShown = (rows, shows) => (rows.every(shows) ? rows : rows.filter(shows))

const NAMES = { position: ['share position', 'option position'], trade: ['share trade', 'option trade'] }

const WHY = { shares: 'only shares are shown', options: 'only options are shown', both: 'some of your accounts show one kind only' }

/** What an empty list says when it is empty only because of that setting, or null: "nothing here" would be untrue. `mode`: what is on
 *  offer as a whole, from tradingMode. Where that is both kinds and something is hidden, one of several accounts hides it. */
export function leftOutWords({ shares = 0, options = 0 }, what, mode) {
  const n = shares + options
  if (!n) return null
  const name = shares && options ? what : NAMES[what][shares ? 0 : 1]
  const counted = what !== 'trade' ? '' : `, but still count${n === 1 ? 's' : ''} in your results`
  return `${n} ${name}${n === 1 ? ' is' : 's are'} hidden${counted}: ${WHY[mode]}. Change it in the menu at the top, under Account settings.`
}
