// UNEWS news alerts: be told the moment a headline (or a post on X) names a stock or says a word, the pure half
// (no React and no imports, so an agent capability can reuse it). The screen is NewsAlerts.jsx.
//
// Three routes in api/routers/alert_taxonomy.py over api/services/alert_taxonomy/news_match.py.
//
// GATE   signed in (401), the same audience as the wire. Switched off on the server: 404.
//
//   GET /api/alerts/taxonomy/news-match
//     { predicates: [{ id, params: { tickers, keywords, mode, watchlists?, tweets? }, ... }],
//       limits: { rules, tickers, keywords, tweets, per_hour | null }, cooldown: { checking, sentence } }
//   POST /api/alerts/taxonomy/news-match   body { tickers, keywords, mode, watchlists, tweets }
//     200 { predicate_id }, the same alert twice is ok; 400 { detail } says why not
//   DELETE /api/alerts/taxonomy/news-match/{id}   200, or 404 when it is already gone
//
// WHAT AN ALERT MATCHES, on the server: a stock the headline names (worked out from its words), or
// a word or phrase of 3 to 60 characters in it. `mode` 'all' needs a stock AND a word.
// WHERE IT GOES: the headline itself only to the alert bell. The email and the phone notice say
// what matched and link back; they never quote the headline (news_match.outside_words).
// POSTS ON X: `limits.tweets` says whether the server watches the followed accounts too; an alert with `tweets: false`
// is headlines only. The phone apps show no posts (lib/xPosts), so there an alert about one is neither listed nor sent.

export const NEWS_ALERTS_URL = '/api/alerts/taxonomy/news-match'
export const newsAlertRemoveUrl = (id) => `${NEWS_ALERTS_URL}/${encodeURIComponent(id)}`

/** The server's floor and ceiling for a word or phrase (transcript_keyword_alerts.normalize_keyword). */
export const WORD_MIN = 3
export const WORD_MAX = 60

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const text = (v) => (v === null || v === undefined ? '' : String(v))
const whole = (v) => (Number.isInteger(v) && v > 0 ? v : null)
const uniq = (list) => [...new Set(list)]
const size = (s) => [...s].length

/** Pure: a word the way the server stores it: trimmed, spaces collapsed, lower case. */
export const cleanWord = (raw) => text(raw).replace(/\s+/g, ' ').trim().toLowerCase()
/** Pure: a stock the way the server stores it. `BRK.B` is `BRK-B`. */
export const cleanTicker = (raw) => text(raw).trim().replace(/^\$/, '').toUpperCase().replace(/\./g, '-')
const TICKER = /^[A-Z][A-Z0-9]{0,9}(?:-[A-Z0-9]{1,4})?$/

/** Pure: one alert's rule in one shape, however it was written. */
export function ruleOf(params) {
  const p = isObj(params) ? params : {}
  return {
    tickers: uniq((Array.isArray(p.tickers) ? p.tickers : []).map(cleanTicker).filter(Boolean)).sort(),
    keywords: uniq((Array.isArray(p.keywords) ? p.keywords : []).map(cleanWord).filter(Boolean)).sort(),
    mode: p.mode === 'all' ? 'all' : 'any',
    watchlists: p.watchlists === true,
    tweets: p.tweets !== false,
  }
}

/** Pure: two rules with the same content are the same alert (the server's own identity). */
export const ruleKey = (rule) => JSON.stringify(ruleOf(rule))

/**
 * Pure: the list answer as the panel needs it.
 *   state 'ok' | 'failed' (not this route's answer)
 */
export function newsAlertsRead(body) {
  if (!isObj(body) || !Array.isArray(body.predicates)) return { state: 'failed', alerts: [], limits: {}, checking: false }
  const l = isObj(body.limits) ? body.limits : {}
  return {
    state: 'ok',
    alerts: body.predicates.filter((p) => isObj(p) && p.id).map((p) => ({ id: text(p.id), rule: ruleOf(p.params) })),
    limits: { rules: whole(l.rules), tickers: whole(l.tickers), keywords: whole(l.keywords), perHour: whole(l.per_hour) },
    checking: body.cooldown?.checking !== false,
    posts: l.tweets === true,
  }
}

const orList = (list) => (list.length < 2 ? list.join('') : `${list.slice(0, -1).join(', ')} or ${list[list.length - 1]}`)

/** Pure: what this alert listens to, in words. `posts`: this screen may speak of posts on X. */
export const ruleSource = (raw, posts) => (posts && ruleOf(raw).tweets ? 'headline or post on X' : 'headline')

/** Pure: an alert in words, after "A headline that": `names NVDA and says "guidance"`. */
export function ruleWords(raw) {
  const r = ruleOf(raw)
  const stocks = [...r.tickers, ...(r.watchlists ? ['a stock on my watchlists'] : [])]
  const parts = []
  if (stocks.length) parts.push(`names ${orList(stocks)}`)
  if (r.keywords.length) parts.push(`says ${orList(r.keywords.map((k) => `"${k}"`))}`)
  return parts.join(r.mode === 'all' ? ' and ' : ', or ')
}

/**
 * Pure: the one-press alert for what the panel is showing.
 * One stock: that stock, with the filter's words when there are any (both must be there).
 * The whole wire with a filter: those words. The whole wire with none: the member's watchlists.
 * Null when the filter is too short or too long for an alert.
 */
export function quickRule({ sym = null, query = '' } = {}) {
  const word = cleanWord(query)
  const fits = size(word) >= WORD_MIN && size(word) <= WORD_MAX
  if (word && !fits) return null
  if (sym) return ruleOf({ tickers: [sym], keywords: word ? [word] : [], mode: word ? 'all' : 'any' })
  return word ? ruleOf({ keywords: [word] }) : ruleOf({ watchlists: true })
}

/**
 * Pure: the form's two boxes as a rule, or why not.
 *   { rule } | { problem }   `problem` is the sentence to show; nothing is sent.
 */
export function formRule({ stocks = '', words = '', watchlists = false, both = false, tweets = true }, limits = {}) {
  const tickers = uniq(text(stocks).split(/[\s,;]+/).map(cleanTicker).filter(Boolean))
  const keywords = uniq(text(words).split(/[,;\n]+/).map(cleanWord).filter(Boolean))
  const bad = tickers.find((t) => !TICKER.test(t))
  if (bad) return { problem: `"${bad}" is not a ticker. Put company names and other words in the Words box.` }
  const odd = keywords.find((k) => size(k) < WORD_MIN || size(k) > WORD_MAX)
  if (odd) return { problem: `"${odd}" cannot be used: a word or phrase needs ${WORD_MIN} to ${WORD_MAX} characters.` }
  if (!tickers.length && !keywords.length && !watchlists) return { problem: 'Give at least one stock or one word.' }
  if (limits.tickers && tickers.length > limits.tickers) return { problem: `One alert holds at most ${limits.tickers} stocks. Make a second alert for the rest.` }
  if (limits.keywords && keywords.length > limits.keywords) return { problem: `One alert holds at most ${limits.keywords} words. Make a second alert for the rest.` }
  const needBoth = both && (tickers.length > 0 || watchlists) && keywords.length > 0
  if (both && !needBoth) return { problem: 'To need both, give a stock and a word.' }
  return { rule: ruleOf({ tickers, keywords, watchlists, tweets, mode: needBoth ? 'all' : 'any' }) }
}

/** Pure: is there room for one more? A sentence when there is not. */
export function fullText(view) {
  const max = view?.limits?.rules
  return max && view.alerts.length >= max ? `You have ${max} news alerts, the most allowed. Remove one first.` : ''
}

/** Pure: how a member is told, from the server's own limits. */
export function howTold(view, posts = false) {
  if (!view.checking) return 'News alerts are paused on the server right now. Yours are kept.'
  const cap = view.limits.perHour
  return 'A match rings your alert bell as it arrives. An email or a phone notice, if you have them on, says what matched and links back to UCT.'
    + (posts ? ' Posts on X are from the accounts UCT follows; the UCT phone app does not show them or send a notice about them.' : '')
    + (cap ? ` At most ${cap} are sent in an hour; the rest are not.` : '')
}

/** Pure: a write that did not land, in words. `did` is 'saved' or 'removed'. */
export function writeFailure(err, did) {
  if (err?.status === 401) return `You are signed out, so the alert was not ${did}. Sign in again.`
  if (err?.status === 400 && did === 'saved') return 'The server did not take that alert, so it was not saved. Check the stocks and the words.'
  if (err?.status === 404) return did === 'removed' ? 'That alert was already gone.' : 'News alerts are switched off on the server right now, so it was not saved.'
  if (err?.status) return `The alert could not be ${did} just now. Nothing changed. Try again.`
  return `The server could not be reached, so this panel cannot say whether the alert was ${did}. Your list is being read again.`
}
