// What an account trades: shares and options, or one of the two (Account settings, "This account trades"). What it leaves out is
// hidden, never deleted. With All accounts chosen every row goes by the account it is in: the settings at hand are then the first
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

/** The rows that are shown: the very same list where none is left out. */
export const keepShown = (rows, shows) => (rows.every(shows) ? rows : rows.filter(shows))

const NAMES = { position: ['share position', 'option position'], trade: ['share trade', 'option trade'] }

/** What an empty list says when it is empty only because of that setting, or null: "nothing here" would be untrue. */
export function leftOutWords({ shares = 0, options = 0 }, what) {
  const n = shares + options
  if (!n) return null
  const [name, why] = shares && options ? [what, 'each account shows one kind only']
    : shares ? [NAMES[what][0], 'only options are shown'] : [NAMES[what][1], 'only shares are shown']
  return `${n} ${name}${n === 1 ? ' is' : 's are'} hidden: ${why}. Change it in the menu at the top, under Account settings.`
}
