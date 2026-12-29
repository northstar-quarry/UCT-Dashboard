// How a search over filters, columns or screens matches what is typed. The page has its own words for them ("Avg daily range",
// "vs 50-day avg"), and a trader types "ADR", "SMA50", "RVOL" or "52 week high": so a thing is found by every name it has (the
// page's, the server's, its header in a table, its key), and by its words in any order.
const flat = s => ` ${String(s ?? '').toLowerCase().replace(/[^a-z0-9%$/]+/g, ' ')} `
const apart = s => s.replace(/\//g, ' ').replace(/(\d)([a-z])/g, '$1 $2').replace(/([a-z])(\d)/g, '$1 $2') // "50sma": "50 sma"

// What traders call a thing beside all of its names: [a name that has this, is also called].
const CALLED = [
  [/ avg /, 'average'],
  [/ [se]ma /, 'ma moving average'],
  [/ (rvol|vol ratio) /, 'rvol relative volume'],
  [/ premarket /, 'pre market after hours extended hours'],
]

/** `typed` -> (shown, ...others) => is it found: what was typed stands in the name shown, or each of its words is in that name
 *  or begins a word of another ("uct50" is "uct 50" too). Nothing typed finds everything. */
export function finds(typed) {
  const whole = String(typed ?? '').trim().toLowerCase(), words = flat(whole).split(' ').filter(Boolean)
  return (shown, ...others) => {
    const label = String(shown ?? '').toLowerCase()
    if (!whole || label.includes(whole)) return true
    if (!words.length) return false
    const said = [shown, ...others].map(flat).join(''), open = apart(said)
    const names = said + open + said.replace(/ [se]ma(?=\d)/g, ' ma') + CALLED.filter(([has]) => has.test(open)).map(([, also]) => ` ${also}`).join('')
    const has = w => label.includes(w) || names.includes(` ${w}`)
    return words.every(w => has(w) || (/\d/.test(w) && apart(w).split(' ').every(has)))
  }
}
