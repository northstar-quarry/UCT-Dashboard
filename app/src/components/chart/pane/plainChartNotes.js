// app/src/components/chart/pane/plainChartNotes.js
//
// ─── THE SHORT SENTENCE FOR EACH NOTE UNDER THE CHART ─────────────────────────────────────────────
//
// ONE TABLE. The engine modules own the full sentences (the honest record, shown word for word behind
// "Why"); this file owns only the plain line a member reads first. It decides nothing.
//
//   · `code`: the note's own code or guard, where it has one (an exact code, or a list of them).
//   · `has`:  fixed parts of the producer's sentence, ALL of which must be there. For notes saved inside a
//             member's document (`meta.disclosures`), which carry no code.
//   · an entry with both needs both. ⛔ The FIRST match wins, so a text variant of a code stands above the code.
//
// ⛔ A NOTE NO ENTRY MATCHES SHOWS ITS PRESENT TEXT (`chartNoteList.js`), never nothing.
// ⛔ `plainChartNotes.test.js` runs every entry against the producers' OWN strings: a producer that rewords its
// sentence turns that test red instead of silently losing its short line.
// House words: "script", "drawing", "left out", "not available". US spelling. No code names, no em dash.

/** What matters, in the order the strip says it. */
export const TIER = Object.freeze({
  MISSING: 0,   // something is not on the chart, or is wrong
  LIMITED: 1,   // it is drawn, with a limit or a difference
  INFO: 2,      // worth a line, last
  ABOUT: 3,     // changes nothing for the member: behind the control, no line of its own
})
const { MISSING, LIMITED, INFO, ABOUT } = TIER

const PLURAL = Object.freeze({ line: 'lines', label: 'labels', box: 'boxes', table: 'tables', linefill: 'fills between lines',
  polyline: 'polylines' })
/** The script's own drawing calls, in words. */
const CALL_WORDS = Object.freeze({ bgcolor: 'A background color', barcolor: 'A bar color', hline: 'A horizontal line',
  fill: 'A fill between lines', plot: 'A line', plotshape: 'A shape', plotchar: 'A marker', plotarrow: 'An arrow plot',
  plotcandle: 'A candle plot', plotbar: 'A bar plot' })
const first = (re, t) => { const m = re.exec(t); return m ? m[1] : null }
const cut = (s, n) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s)

/** The thing a "`X` ..." sentence is about: the script's own title in quotes, or a drawing call in words. */
export function subjectOf(t) {
  // two fills of one script are two notes: each names the levels it lies between
  const between = /^`fill` \((.+?) \/ (.+?)\) is not drawn/.exec(t)
  if (between) return `The fill between ${between.slice(1).map((n) => (/^hline \d+$/.test(n) ? n.replace('hline', 'level') : `"${cut(n, 24)}"`)).join(' and ')}`
  const m = /^\W{0,2}`([^`]+)`(?:\s+"([^"]+)")?(?:\s*\((line \d+)\))?/.exec(t)
  if (!m) return 'Part of this script'
  if (m[2]) return `"${cut(m[2], 28)}"`
  const level = first(/^hline (\d+)$/, m[1])          // the producer's own name for an untitled level
  if (level) return `Level ${level}`
  const call = Object.hasOwn(CALL_WORDS, m[1]) ? CALL_WORDS[m[1]] : null
  if (call) return m[3] ? `${call} (${m[3]})` : call
  return `"${cut(m[1], 28)}"`
}
/** A symbol a member would recognize, from the first quoted name, or null (never an internal data name). */
export function symbolOf(t) {
  const s = first(/`"?([^`"]+)"?`/, t)
  return s && /^(?:[A-Z]{2,8}:)?[A-Z]{1,5}(?:[.-][A-Z])?$/.test(s) ? s : null
}
const dataOf = (t) => { const s = symbolOf(t); return s ? `${s} data` : 'Some data this indicator reads' }

const FROM_LISTING_UNCHECKED = 'only been checked against TradingView from the listing on daily charts'
const LISTING_CODES = ['bar-index:window', 'bar-index:early-bars', 'running-total:window', 'running-total:early-bars',
  'bar-index:first-bar', 'var-origin:window', 'var-origin:bars', 'window-extreme:left-edge',
  'request:htf-first-period-partial', 'stoch:left-edge', 'rci:left-edge', 'percentile:left-edge']

// ⛔ An id is this table's own name, never shaped like a refusal code (a guard namespace, a colon, a word):
// tools/support_loop/refusal_codes.py would read it as one.
const E = (id, tier, match, short) => Object.freeze({ id, tier, ...match, short })

// ─── the drawing note: one note made of several parts (`objectLoss.js`), so the line says its strongest part ─────
/** Each part the drawing note can hold, strongest first: `[id, test, words]`. */
const DRAWING_PARTS = Object.freeze([
  ['none-error', /None of this script's drawings are shown on this chart: it stops with an error/, () => 'No drawings are shown: the script stops with an error on this chart, as on TradingView.'],
  ['none', /None of this script's drawings are shown on this chart/, () => 'None of this script\'s drawings are shown on this chart.'],
  ['plots-only', /plots are shown, but its drawings are not/, () => 'The lines are shown, but the drawings are left out: we can\'t follow what it removes yet.'],
  ['last-bars', /not drawn: it (?:is computed on|runs on) its last bars only/, () => 'Lines, labels, boxes and tables are left out: this script runs on its last bars only.'],
  ['held-back', /^Its (.+?) are not drawn: they differ from TradingView/, (m) => `The ${m[1]} are left out: they don't match TradingView yet.`],
  ['no-family', /No (.+?) (?:is|are) shown(?: on this chart)?:/, (m) => `No ${m[1]} ${/ or |s$/.test(m[1]) ? 'are' : 'is'} shown: we can't match TradingView's exactly on this chart.`],
  ['count', /^(\d+) of (\d+) drawing elements in this script/, (m) => `${m[1]} of ${m[2]} drawing steps aren't supported yet, so the drawings are incomplete.`],
  ['unplaced', /(\d+) of the (\d+) drawings this script holds on this chart could not be placed/, (m) => `${m[1]} of ${m[2]} drawings couldn't be placed on this chart, so the picture is incomplete.`],
  ['some-left-out', /Some (.+?) are not shown on this chart:/, (m) => `Some ${m[1]} are left out: their values can't be worked out on this chart.`],
  ['older', /Older (.+?) are held back on this chart/, (m) => `Older ${m[1]} are left out on this chart. The newest ones are drawn.`],
  ['unsupported', /This script uses .+ which this chart doesn't draw yet/, () => 'Some kinds of drawing in this script aren\'t supported yet, so it is incomplete.'],
  ['last-bar-run', /last-bar calculation/, () => 'Some drawings are left out: this script\'s last-bar step couldn\'t run here.'],
  ['run-not-served', /The complete set of this script's drawings isn't shown on this chart/, () => 'Some of this script\'s drawings are left out on this chart.'],
])
const MORE_LEFT_OUT = ' More is left out too.'
/** The drawing note's line: its strongest part, and that there is more where the note says more. */
export function drawingShort(text) {
  const parts = DRAWING_PARTS.map(([id, re, words]) => ({ id, m: re.exec(text), words })).filter((p) => p.m)
  if (!parts.length) return null
  const said = parts[0].words(parts[0].m)
  // "none" covers every other part; a table or a family named beside another loss does not
  const whole = ['none-error', 'none', 'plots-only', 'last-bars'].includes(parts[0].id)
  return whole || parts.length === 1 ? said : `${said}${MORE_LEFT_OUT}`
}

export const PLAIN_NOTES = Object.freeze([
  // ─── the script stopped, or has nothing to show yet ───────────────────────────────────────────────
  E('stop:script-error', MISSING, { has: ['User-defined error:', 'the script stopped itself'] }, 'The script stopped itself with an error, so nothing is drawn. TradingView does the same.'),
  E('stop:budget-row', MISSING, { has: ["stopped by this chart's time budget"] }, 'Stopped: it took too long on this chart. Press Retry to run it again.'),
  E('stop:tv-start-timeframe', MISSING, { has: ['only from the first bar TradingView uses', 'has not been checked on this timeframe'] }, 'Not drawn: TradingView\'s starting bar isn\'t known on this timeframe. Try another timeframe.'),
  E('stop:tv-start-view', MISSING, { has: ['only from the first bar TradingView uses', 'In replay'] }, 'Not drawn in replay, on a fixed date range or with overnight trading shown.'),
  E('stop:tv-start-short', MISSING, { has: ['only from the first bar TradingView uses', 'older than the history loaded here'] }, 'Not drawn: it starts on a bar older than the history loaded here.'),
  E('stop:tv-start', MISSING, { has: ['only from the first bar TradingView uses'] }, 'Not drawn: we can\'t be certain which bar TradingView starts this script from.'),
  E('stop:history-start', MISSING, { code: 'runtime:history-start' }, 'Not drawn: it must start from TradingView\'s first bar, and we can\'t confirm this chart does.'),
  E('stop:time-budget', MISSING, { code: 'runtime:time-budget' }, 'Not drawn: it took too long on this chart, so it was stopped.'),
  E('stop:limit', MISSING, { code: 'runtime:limit' }, 'Not drawn: this script needs more work than one chart allows.'),
  E('stop:no-answer', MISSING, { code: 'runtime:worker-unresponsive' }, 'Not drawn: it didn\'t finish in time. Change the symbol or timeframe to try again.'),
  E('stop:no-answer-2', MISSING, { has: ['the background worker that computes this script did not answer'] }, 'Not drawn: it didn\'t finish in time. It tries again on the next update.'),
  E('stop:load-failed', MISSING, { code: 'runtime:load-failed' }, 'Not drawn: part of the app didn\'t load. Reload the page to try again.'),
  E('stop:off', MISSING, { code: 'runtime:switched-off' }, 'Not drawn: scripts like this are switched off for you right now. Your copy is saved.'),
  E('stop:killed', MISSING, { code: 'runtime:killed' }, 'Not drawn: this script is switched off for now. Your copy is saved.'),
  E('stop:forming', MISSING, { code: 'pane:forming-ungraded', has: ['not drawn on this chart'] }, 'Not drawn yet: it appears once this bar has finished.'),
  E('stop:other-data-late', MISSING, { code: 'runtime:request-lag' }, 'Not drawn: the newest bars of another symbol it reads haven\'t arrived.'),
  E('stop:failed', MISSING, { code: 'runtime:failed' }, 'Not drawn: the script stopped with an error on this chart.'),
  E('stop:strategy-window', MISSING, { code: 'runtime:strategy-start' }, 'Not drawn: this strategy\'s trades would change with every new bar in this view.'),
  E('stop:js-slow', MISSING, { has: ['stopped because it ran too long on this computer'] }, 'Not drawn: it ran too long. Reload the page, or ask Create Indicator for a faster version.'),
  E('stop:js-work', MISSING, { has: ['stopped because it does too much work for this many bars'] }, 'Not drawn: it does too much work for this many bars. Ask for a fix in Create Indicator.'),
  E('stop:js-memory', MISSING, { has: ['stopped because it used more memory'] }, 'Not drawn: it used too much memory. Ask for a lighter version in Create Indicator.'),
  E('stop:js-mistake', MISSING, { has: ['its code has a mistake and cannot run'] }, 'Not drawn: its code has a mistake. Open it in Create Indicator and ask for a fix.'),
  E('stop:js-error', MISSING, { has: ['its code stopped with an error'] }, 'Not drawn: its code stopped with an error. Ask for a fix in Create Indicator.'),
  E('stop:js-shorter-timeframe', MISSING, { has: ['shorter bars cannot be made out of longer ones', 'It draws on a chart below'] },
    (t) => `Not drawn: it reads ${first(/the (\d+)-minute timeframe/, t)}-minute bars, and this chart's bars are longer. Use a chart below ${first(/chart below (\d+) minutes/, t)} minutes.`),
  E('stop:js-uneven-timeframe', MISSING, { has: ['-minute bars do not fit into it evenly'] },
    (t) => `Not drawn: this chart's bars don't fit evenly into the ${first(/the (\d+)-minute timeframe/, t)}-minute bars it reads. Try another timeframe.`),
  E('stop:js-start', MISSING, { has: ['could not start the part that runs JavaScript indicators'] }, 'Not drawn: JavaScript indicators didn\'t start. Reload the page to try again.'),
  E('wait:drawings', MISSING, { has: ['waiting for', "this script's drawings are drawn when"] }, 'Its drawings are waiting for the newest bars of another symbol.'),
  E('wait:values', MISSING, { has: ['waiting for', 'this script is drawn bar by bar when'] }, 'Waiting for the newest bars of another symbol. It is drawn when they arrive.'),
  E('computing:drawings', MISSING, { has: ["still computing this script's drawings"] }, 'Still working out its drawings. They appear when that finishes.'),
  E('computing:values', MISSING, { has: ['still computing this script bar by bar'] }, 'Still calculating. It appears when that finishes.'),
  E('computing:js', MISSING, { has: ['UCT is running this script on this chart'] }, 'Still calculating. It appears when that finishes.'),
  E('colors:not-shown', MISSING, { has: ['The colours from', "aren't shown on this chart"] }, 'This script\'s candle or background colors aren\'t shown on this chart.'),
  E('stop:other', MISSING, { has: ['not drawn on this chart'], guarded: true }, 'Not drawn: part of this script can\'t run on this chart.'),

  // ─── a value this chart cannot answer (`interpret.js::CHART_CLOCK_WITHHELD`, by code) ─────────────────────
  E('older-bars', MISSING, { code: 'older-bars' }, 'Not drawn: this needs older bars than this chart has.'),
  E('clock:from-listing', MISSING, { code: LISTING_CODES, has: [FROM_LISTING_UNCHECKED] }, 'Not drawn on this timeframe yet. Switch to a daily chart to see it.'),
  E('clock:early-bars', LIMITED, { code: LISTING_CODES, has: ['The first bars of this indicator are left blank'] }, 'The first bars are left out: they need older bars than this chart has loaded.'),
  E('clock:listing-pass', MISSING, { code: 'var-origin:listing-pass' }, 'Left out here: this value can only be worked out on the chart itself.'),
  E('clock:day-shape', MISSING, { code: 'time-day:off-session' }, 'Values based on the day\'s open are left out. Try a daily or regular-hours chart.'),
  E('clock:day-zone', MISSING, { code: 'time-day:exchange-zone' }, 'Values based on the day\'s open are left out for markets that trade around the clock.'),
  E('clock:day-overnight', LIMITED, { code: 'time-day:overnight' }, 'Values based on the day\'s open are left out on overnight bars. Other bars are drawn.'),
  E('clock:day-no-timeframe', MISSING, { code: 'time-day:no-timeframe' }, 'Values based on the day\'s open are not available here. They are drawn on a chart.'),
  E('clock:session-window', MISSING, { code: 'time-session:day-on-other-chart' }, 'Values based on this time window are left out here. Switch to a daily chart.'),
  E('clock:period-timeframe', MISSING, { code: 'time-anchor:not-daily' }, 'Week, month and year starts are left out on this timeframe. Try 5, 15 or 60 minutes, or daily.'),
  E('clock:period-weekend', MISSING, { code: 'time-anchor:weekend-bars' }, 'Week, month and year starts are not available for this symbol, so they are left out.'),
  E('clock:period-other-bars', MISSING, { code: 'time-anchor:other-bars' }, 'A bar time read from another symbol or timeframe is not available, so it is left out.'),
  E('clock:own-time', MISSING, { code: 'time-own:chart-unwitnessed' }, 'Values based on bar times are left out here. Try 5, 15 or 60 minutes, or daily.'),
  E('clock:no-dates', MISSING, { code: 'time-clock:unreadable' }, 'These bars have no usable date and time, so values based on them are left out.'),
  E('clock:weekend-session', MISSING, { code: 'time-clock:weekend-session' }, 'This symbol\'s day starts at another hour on TradingView, so values based on it are left out.'),
  E('clock:extended', MISSING, { code: 'time-clock:outside-session' }, 'Week and month starts are left out with extended hours on. Turn them off to see them.'),
  E('clock:period-open', LIMITED, { code: 'time-anchor:period-open-missing' }, 'Periods whose opening day is missing are left out. The rest is drawn.'),
  E('clock:utc-day', LIMITED, { code: 'time-anchor:utc-day-clock' }, 'Some bars around clock changes are left out. The rest is drawn.'),
  E('clock:close-timeframe', MISSING, { code: 'time-close:not-daily' }, 'Week and month closes are left out here. Try a daily, weekly or monthly chart.'),
  E('clock:close-weekend', MISSING, { code: 'time-close:weekend-bars' }, 'Week and month closes are left out for symbols that trade on weekends.'),
  E('daily:day-missing', LIMITED, { code: 'daily-read:day-not-held' }, 'Bars whose daily data isn\'t loaded are left out. Other bars are drawn.'),
  E('daily:none', MISSING, { code: 'daily-read:no-daily-bars' }, 'Daily values are left out in this view. They are drawn on an intraday chart.'),
  E('longer:timeframe', MISSING, { code: 'request:other-timeframe' }, 'Values from another timeframe are left out here. Switch to a daily chart.'),
  E('longer:first-period', LIMITED, { code: 'request:htf-first-period-partial' }, 'The first week, month or longer bar is incomplete here, so its values are left out.'),
  E('longer:first-period-ahead', LIMITED, { code: 'request:htf-lookahead-first-period-partial' }, 'The first longer period is incomplete on this chart, so its values are left out.'),
  E('longer:holidays', LIMITED, { code: 'request:htf-venue-calendar' }, 'Some weekly or monthly values around holidays are left out for this symbol.'),
  E('longer:intraday-hours', MISSING, { code: 'request:htf-intraday-session' }, 'Longer intraday values are left out: they are not available for these trading hours.'),
  E('longer:newest', LIMITED, { code: 'request:htf-newest-unconfirmed' }, 'The newest bar is left out until the next one arrives. Earlier bars are drawn.'),
  E('longer:forming', LIMITED, { code: 'request:htf-lookahead-forming-unmeasured' }, 'The bar still forming is left out. Every finished bar is drawn.'),
  E('history:first-bars', LIMITED, { code: 'history:before-chart' }, 'The first bars are left out: they need older bars than this chart has loaded.'),
  E('count:all', MISSING, { code: 'bar-index:window' }, 'Values that count from the symbol\'s first bar are left out: we can\'t confirm this chart starts there.'),
  E('count:early', LIMITED, { code: 'bar-index:early-bars' }, 'Some early bars are left out: their bar count may be lower here than on TradingView.'),
  E('total:all', MISSING, { code: 'running-total:window' }, 'Running totals are left out: they need every bar since the symbol was listed.'),
  E('total:early', LIMITED, { code: 'running-total:early-bars' }, 'Some early bars of a running count are left out: older bars may be missing.'),
  E('first-bar', LIMITED, { code: 'bar-index:first-bar' }, 'What starts on the symbol\'s first bar is left out at the start of this chart.'),
  E('carried:all', MISSING, { code: 'var-origin:window' }, 'A value carried from the symbol\'s first bar is left out: we can\'t confirm this chart starts there.'),
  E('carried:some', LIMITED, { code: 'var-origin:bars' }, 'Bars before the script first sets its value here are left out. Later bars are drawn.'),
  E('extreme:early', LIMITED, { code: 'window-extreme:left-edge' }, 'Early highs and lows are left out: they need older bars than this chart has loaded.'),
  E('stoch:flat', LIMITED, { code: 'stoch:flat-window' }, 'The stochastic is left out on some bars where price was flat.'),
  E('stoch:early', LIMITED, { code: 'stoch:left-edge' }, 'The first stochastic values are left out: they need older bars than are loaded.'),
  E('percentile:early', LIMITED, { code: 'percentile:left-edge' }, 'The first percentile values are left out: they need older bars than are loaded.'),
  E('rci:early', LIMITED, { code: 'rci:left-edge' }, 'The first RCI values are left out: they need older bars than are loaded.'),
  E('since:from', LIMITED, { code: 'vwap:before-first-anchor', has: ['On this chart that first happens on'] }, (t) => `Drawn from ${first(/first happens on ([A-Z][a-z]+ \d+, \d{4})/, t)}, when its event first happens on this chart.`),
  E('since:never', MISSING, { code: 'vwap:before-first-anchor', has: ["hasn't happened on the bars this chart has"] }, 'Nothing to draw: its event hasn\'t happened on these bars. Try a chart that goes back further.'),
  E('vwap:early', LIMITED, { code: 'vwap:before-first-anchor' }, 'VWAP starts at its first anchor on this chart. Earlier bars are left out.'),
  E('compare:unknown', MISSING, { code: 'pine:bool-na-unwitnessed' }, 'One comparison has no certain answer here, so what it draws is left out.'),
  E('opening-range:long', MISSING, { code: 'opening-range:bars-longer' }, 'The opening range is left out: these bars are longer than it. Use a shorter timeframe.'),
  E('opening-range:uneven', MISSING, { code: 'opening-range:bars-do-not-divide' }, 'The opening range is left out: these bars don\'t fit it evenly. Try another timeframe.'),
  E('tie', LIMITED, { code: 'pine:tie-unwitnessed' }, 'Bars with two equal highs or lows are left out. Other bars are drawn.'),

  // ─── how far back a run reaches, and the newest bars ──────────────────────────────────────────────
  E('window:last-bars', LIMITED, { code: 'calc-bars:window' }, (t) => `Calculated on the last ${first(/last ([\d,]+) bars/, t)} bars only, as the script asks.`),
  E('window:requests', MISSING, { code: 'pine:calc-bars-request' }, 'Not drawn: it reads other bars while running on its last bars only.'),
  E('window:newest', LIMITED, { code: 'pine:calc-bars-forming' }, 'The newest bar is left out until it has finished.'),
  E('window:js', LIMITED, { code: 'script:newest-bars' }, (t) => `Calculated from ${first(/calculated from ([A-Z][a-z]+ \d+, \d{4}|a later bar)/, t)}. Older bars on this chart are left out.`),
  E('running:short', LIMITED, { code: 'running-value:window-short' }, (t) => `A running value looks back only ${first(/only ([\d,]+) bars/, t)} bars, so on some bars it leaves out what came before.`),
  E('running:never', LIMITED, { code: 'running-value:no-restart-here' }, (t) => `A running value covers just the last ${first(/just the last ([\d,]+) bars/, t)} bars, not everything since its start.`),
  E('newest:overnight', LIMITED, { code: 'runtime:request-overnight' }, 'Overnight bars are left out: another symbol it reads has none.'),
  E('newest:forming', LIMITED, { code: 'pane:forming-ungraded' }, 'The newest bar is left out until it has finished. Earlier bars are drawn.'),
  E('loading:history', INFO, { code: 'chart:first-page' }, 'Loading older history. The newest bars are drawn first.'),
  E('tv-first-bar', INFO, { has: ['Calculated from', 'the first bar TradingView uses on this chart'] }, (t) => `Starts on ${first(/Calculated from ([A-Z][a-z]+ \d+, \d{4})/, t)}, the first bar TradingView uses here.`),
  E('index-history', LIMITED, { code: 'index-history:vendor-prefix' }, 'Older intraday index closes can differ slightly from TradingView\'s.'),

  // ─── data an indicator reads ─────────────────────────────────────────────────────────────
  E('data:late', MISSING, { code: 'other-symbol:data-late' }, 'Recent bars are left out: the latest data hasn\'t arrived yet.'),
  E('data:dates', ABOUT, { code: 'other-symbol:data-freshness' }, (t) => {
    const last = first(/last updated (\d{4}-\d{2}-\d{2})/, t), next = first(/next update is due by (\d{4}-\d{2}-\d{2})/, t)
    return last && next ? `Its data was last updated ${last}. The next update is due by ${next}.` : 'When its data was last updated, and when the next update is due.'
  }),
  E('data:starts', LIMITED, { code: ['other-symbol:event-before-record', 'other-symbol:financial-unknown', 'other-symbol:breadth-before-record', 'other-symbol:before-held'] }, (t) => {
    const from = first(/Not drawn before (\d{4}-\d{2}-\d{2})/, t)
    return from ? `Left out before ${from}: the data it reads isn't known earlier.` : 'Some bars are left out: the data it reads isn\'t known there.'
  }),
  E('data:too-many', MISSING, { code: 'other-symbol:fan-out' }, 'Some symbols are left out: this indicator reads more than one chart can load.'),
  E('data:breadth-intraday', MISSING, { code: 'other-symbol:breadth-intraday' }, 'Market breadth is left out on intraday charts. Switch to a daily chart.'),
  E('data:breadth', MISSING, { code: ['other-symbol:breadth-not-held', 'other-symbol:breadth-exchange', 'other-symbol:breadth-unknown', 'other-symbol:breadth-spread', 'other-symbol:breadth-not-available'] }, 'A market breadth series it reads is not available, so what needs it is left out.'),
  E('data:company-timeframe', MISSING, { code: ['other-symbol:financial-timeframe', 'other-symbol:event-timeframe'] }, 'Company data it reads is left out on this timeframe. Switch to a daily chart.'),
  E('data:company', MISSING, { code: ['other-symbol:financial-field', 'other-symbol:financial-period', 'other-symbol:financial-symbol',
    'other-symbol:financial-currency', 'other-symbol:financial-argument', 'other-symbol:financial-not-available', 'other-symbol:financial-none',
    'other-symbol:financial-withheld'] }, 'A company figure it reads is not available here, so what needs it is left out.'),
  E('data:events', MISSING, { code: ['other-symbol:event-spelling', 'other-symbol:event-field', 'other-symbol:event-symbol', 'other-symbol:event-currency',
    'other-symbol:event-argument', 'other-symbol:event-not-available', 'other-symbol:event-none'] }, 'Earnings, dividend or split data it reads is not available here, so it is left out.'),
  E('data:try-later', MISSING, { code: ['other-symbol:financial-unavailable', 'other-symbol:event-unavailable'] }, 'Company data couldn\'t be loaded just now, so what needs it is left out.'),
  E('data:symbol-timeframe', MISSING, { code: 'other-symbol:witness-timeframe' }, (t) => `${dataOf(t)} is not available on this timeframe, so it is left out.`),
  E('data:symbol', MISSING, { code: ['other-symbol:bare', 'other-symbol:venue-unreadable', 'other-symbol:venue-unconfirmed', 'other-symbol:venue-mismatch',
    'other-symbol:chart-prefix-unconfirmed', 'other-symbol:class-share', 'other-symbol:not-held', 'other-symbol:exchange-unconfirmed', 'other-symbol:no-bars',
    'other-symbol:unspelled', 'other-symbol:framed', 'other-symbol:venue-foreign', 'other-symbol:witness-pending', 'other-symbol:seed-unregistered'] },
  (t) => `${dataOf(t)} is not available here, so what needs it is left out.`),
  E('data:shorter-timeframe', MISSING, { code: 'lower-tf:formula-unsupported' }, 'Left out: this formula reads a shorter timeframe, which is not available here.'),
  E('months:weeks', LIMITED, { code: 'script:months-from-weeks' }, 'Months are put together from whole weeks here, so each can be a few days off.'),
  E('minutes:none', MISSING, { code: 'script:minutes-from-day', has: ['UCT holds no'] }, 'No minute bars are held for the bars shown, so what it reads inside each bar is empty.'),
  E('minutes:day', LIMITED, { code: 'script:minutes-from-day' }, 'It reads the minutes inside each bar, and those go back months, not years. Older bars are left blank.'),
  E('months:day', LIMITED, { code: 'script:months-from-day' }, 'Monthly values start where the daily bars start. Older bars are left blank.'),
  E('data:uct-breadth', LIMITED, { code: 'script:uct-breadth' }, 'It uses UCT\'s own breadth counts, which run lower than the official totals.'),

  // ─── notes saved with the script (no code) ───────────────────────────────────────────────────────
  E('drawings:from-run', INFO, { name: 'Drawings', has: ['are made by the same bar-by-bar run', 'whose result is not known exactly is not drawn'] }, 'Drawings are made the way TradingView makes them. A kind we can\'t match is left out.'),
  E('drawings', MISSING, { name: 'Drawings' }, drawingShort),
  E('about:bar-by-bar', ABOUT, { name: 'Drawn bar by bar', has: ['This script is drawn by running it bar by bar, the way TradingView does'] }, 'This script runs bar by bar, the way TradingView runs it.'),
  E('no-backtest', MISSING, { has: ['This script is a strategy, and its backtest is not run on this chart'] }, 'This is a strategy, but its backtest doesn\'t run here, so there is no report.'),
  E('parts:not-drawn', MISSING, { has: ['This script also writes', 'does not draw here yet'] }, (t) => {
    const what = (first(/This script also writes (.+?), which a script/, t) || '').replace(/colour/g, 'color')
    const said = `Not drawn yet: ${what}.`
    return what && said.length < 110 ? said : 'Some parts of this script are not drawn yet.'
  }),
  E('trade-arrows:some', MISSING, { name: 'Trade markers', has: ['Trade markers are left off'] }, (t) => {
    const n = first(/left off (\d+) bars?/, t)
    return `Trade arrows are left out on ${n} ${n === '1' ? 'bar' : 'bars'} where orders filled together. The report lists every trade.`
  }),
  E('trade-arrows:none', MISSING, { name: 'Trade markers' }, 'Trade arrows are left out on this chart. The script\'s lines are still drawn.'),
  E('alert', INFO, { name: 'alertcondition', has: ['is available under Alerts; it is not drawn on the chart'] }, (t) => `The alert "${cut(first(/alert condition '(.*)' is available/, t) || 'in this script', 40)}" is under Alerts. It is not drawn on the chart.`),
  E('daily-request', LIMITED, { name: 'baseTimeframeFolds', has: ["read as the chart's own daily bars", 'withheld rather than drawn'] }, 'Its daily values are drawn on daily charts only. Other timeframes leave them out.'),
  E('depends:history', LIMITED, { name: 'window_dependent', has: ['counts from the first bar that was loaded'] }, (t) => `Its values depend on how much history is loaded${bars(t)}.`),
  E('depends:extreme', LIMITED, { name: 'extreme_dependent', has: ['highest or lowest value since the first bar that was loaded'] }, (t) => `Its high or low covers only the history loaded${bars(t)}.`),
  E('tables:scaled', LIMITED, { name: 'Tables', has: ['Tables are scaled to fit this screen width'] }, 'Tables are scaled to fit this screen, so text is not the original size.'),
  E('source:classification', LIMITED, { has: ['it uses UCT data for it', 'classification may differ'] }, 'Sector or industry comes from UCT data and may differ from TradingView\'s.'),
  E('source:random', LIMITED, { has: ['draws random numbers and gives them no seed'] }, 'It draws random numbers, so it looks different on TradingView every time.'),
  E('source:company', LIMITED, { has: ['It uses UCT data (company filings)'] }, 'Company figures come from filings, so they can differ from TradingView\'s.'),
  E('source:events', LIMITED, { has: ['It uses UCT', 'each event is placed on the chart'] }, (t) => `${first(/It uses (UCT \w+ data)/, t)} is used, so some values can differ from TradingView's.`),
  E('source:breadth', LIMITED, { name: /^USI:/, has: ['UCT'] }, 'It uses UCT\'s own breadth counts, which differ from TradingView\'s.'),
  E('source:symbol', LIMITED, { has: ["It uses UCT's own data for that symbol"] }, (t) => `${symbolOf(t) || 'Another symbol'} uses UCT's own data, so values can differ from TradingView's.`),
  E('settings:kept', LIMITED, { name: 'Settings', has: ["Kept at the author's default:"] }, 'Some settings can\'t be changed here and stay at the script\'s defaults.'),
  E('settings:not-offered', LIMITED, { has: ['is not offered as a setting:'] }, (t) => `The setting ${first(/^("[^"]+")/, t) || subjectOf(t)} can't be changed here.`),
  E('settings:moves-plot', LIMITED, { has: ['it is not offered as an adjustable setting here'] }, (t) => `${subjectOf(t)} can't be changed here. Edit it in the script and paste it again.`),
  E('settings:not-gray', LIMITED, { has: ['is not greyed here as it is on TradingView'] }, (t) => `The setting ${subjectOf(t)} stays active here where TradingView grays it out.`),
  E('look:solid', LIMITED, { has: ['is drawn with a solid line:'] }, (t) => `${subjectOf(t)} is drawn as a solid line, not in the script's own line style.`),
  E('look:color', LIMITED, { has: ['colour not reproduced:'] }, (t) => `${subjectOf(t)} isn't in the script's color. You can pick a color in its settings.`),
  E('look:level', LIMITED, { has: ['style not reproduced:'] }, (t) => `${subjectOf(t).replace(/^"/, 'The level "')} is drawn as a plain line, not in the script's own style.`),
  E('look:shift', LIMITED, { has: ['is drawn at the bar that computed it'] }, (t) => `${subjectOf(t)} is not shifted sideways the way the script asks.`),
  E('look:price-line', LIMITED, { has: ['is drawn, with one difference:', 'its `trackprice` adds a price line'] }, (t) => `${subjectOf(t)} is drawn without the price line TradingView adds across the scale.`),
  E('look:price-line-by-line', LIMITED, { has: ['` on line ', 'its `trackprice` adds a price line'] }, (t) => `The plot on line ${first(/ on line (\d+)/, t)} is drawn without its price line across the scale.`),
  E('look:last-bars', LIMITED, { has: ['` on line ', 'its `show_last` draws it on the last bars only'] }, (t) => `The plot on line ${first(/ on line (\d+)/, t)} shows only its last bars on TradingView. We can't read how many.`),
  E('look:difference', LIMITED, { has: ['is drawn, with one difference:'] }, (t) => `${subjectOf(t)} is drawn with one difference from TradingView.`),
  E('paint:from-run', MISSING, { has: ['takes its colour from running the script bar by bar'] }, (t) => `${subjectOf(t)} shows only from the symbol's first day, at the script's own settings.`),
  E('repaint:next', LIMITED, { has: ['can move until the next bar arrives'] }, 'A point can still move until the next bar arrives.'),
  E('repaint:closed', LIMITED, { has: ['can move after its bar has closed'] }, 'A point can still move after its bar has closed.'),
  E('part:read-back', MISSING, { name: 'Not drawn on this chart', has: ["read back from the script's drawings"] }, (t) => `${subjectOf(t)} is left out: it needs bars from the symbol's first day. Drawings are shown.`),
  E('part:arrows', MISSING, { has: [' is not drawn:', 'the colours of its up and down arrows'] }, (t) => `${subjectOf(t)} is left out: this chart could not work out the colours of its arrows.`),
  E('part:not-drawn', MISSING, { has: [' is not drawn:'] }, (t) => `${subjectOf(t)} is left out: this chart can't draw it yet.`),
])

function bars(t) { const n = first(/([\d,]+) bars here/, t); return n ? ` (${n} bars here)` : '' }

const CODE_IN_NOTE = /\(([a-z][\w-]*:[A-Za-z0-9][\w.:-]*)\)/

const nameFits = (e, name) => e.name === undefined || (e.name instanceof RegExp ? e.name.test(String(name || '')) : e.name === name)
const codeFits = (e, code) => e.code === undefined || (Array.isArray(e.code) ? e.code.includes(code) : e.code === code)

/**
 * The plain line for one note: `{id, tier, short}`, or `null` where no entry matches (the caller then shows the note's
 * present text). `text` is the note as its producer wrote it, without the indicator's name in front.
 *
 * @param {{name?: string, code?: string|null, text: string}} note
 */
export function plainNoteOf({ name = '', code = null, text } = {}) {
  if (typeof text !== 'string' || !text) return null
  // a stop's guard rides inside its sentence: "not drawn on this chart (runtime:limit): ..."
  const inText = /^not drawn/.test(text) ? first(CODE_IN_NOTE, text) : null
  const known = code || inText
  for (const e of PLAIN_NOTES) {
    if (!nameFits(e, name) || !codeFits(e, known) || (e.has && !e.has.every((p) => text.includes(p)))) continue
    if (e.guarded && !inText) continue
    const short = typeof e.short === 'function' ? e.short(text) : e.short
    // ⛔ a sentence whose number or name could not be read is no sentence: the present text stands
    if (typeof short !== 'string' || !short || /\bnull\b|undefined/.test(short)) return null
    return { id: e.id, tier: e.tier, short }
  }
  return null
}
