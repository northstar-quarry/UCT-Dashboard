// app/src/components/chart/pane/plainChartNotes.test.js
//
// ⛔ THE PRODUCERS' OWN STRINGS, never a copy of them: a producer that rewords its sentence so that the table no longer
// knows it turns this file red. (The sentences of open PRs #6000 and #6011 are written out, because their producers
// are not on this branch.)
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { describe, expect, it } from 'vitest'
import { PLAIN_NOTES, plainNoteOf, TIER } from './plainChartNotes'
import { CHART_CLOCK_WITHHELD, LISTING_LATER_NOTES, LISTING_UNVERIFIED_NOTE, TF_LIVE_FORMING_CODE, TF_LIVE_FORMING_SENTENCE,
  dataFreshnessSentence, dataLateSentence, otherSymbolBeforeHeldSentence, REFUSALS, intradayHtfRefusal } from '../engine/ast/interpret'
import { requirementNote, foldNotesForOutput, alertNoteForOutput, FOLD_NOTES } from '../engine/ast/parse'
import { objectLossNote, withRenderDrops, notShownSentence, NOT_SHOWN, partlyNotComputableSentence, stoppedRunSentence,
  runHalfRefusedSentence, runtimeUnknownSentence } from '../engine/ast/objectLoss'
import { heldDrawingsNote } from '../engine/heldWithholds'
import { substitutionNotesFor, otherSymbolSourceNotesFor } from '../engine/ast/symbolSubstitution'
import { randomNotesFor } from '../engine/ast/pineBuiltinSources'
import { lexPine } from '../engine/ast/pine'
import { OTHER_SYMBOL_REFUSAL } from '../engine/otherSymbols'
import { EARLY_BARS_PLAIN } from '../engine/binder'
import { runtimeErrorWords } from '../engine/runtimeErrorText'
import { RUNTIME_COMPUTING_SENTENCE, RUNTIME_DRAWINGS_COMPUTING_SENTENCE, runtimeWaitingSentence, runtimeDrawingsWaitingSentence,
  runtimeRunStopOf } from '../engine/nativeRegistry'
import { withColumnErrors } from '../engine/astColumns'
import { SCRIPT_COMPUTING_SENTENCE } from '../engine/scriptColumns'
import { scriptRunStopOf } from '../engine/jsLane/scriptStops'
import { scriptWindowSentence, SCRIPT_WINDOW_CODE } from '../engine/jsLane/scriptWindow'
import { DEEPVUE_READS, breadthNotice } from '../engine/jsLane/deepvueReads'
import { FIRST_PAGE_CODE, FIRST_PAGE_NOTE } from '../engine/firstPage'
import { INDEX_HISTORY_CODE, INDEX_HISTORY_NOTE } from '../engine/indexHistoryNotice'
import { FORMULA_LTF_GUARD, FORMULA_LTF_MESSAGE } from '../engine/evaluability'
import { resetWindowNote } from '../engine/resetWindows'
import { overnightSentence, REQUEST_OVERNIGHT_GUARD } from '../engine/runtime/overnightTail'
import { calcBarsWindowSentence, calcBarsRequestSentence, calcBarsFormingSentence, CALC_BARS_WINDOW_CODE, CALC_BARS_REQUEST_GUARD,
  CALC_BARS_FORMING_GUARD } from '../engine/calcBarsWindow'
import { TABLES_FIT } from '../engine/objectTableDom'
import { hlineNotReproducedNote, hlineWithheldNote } from '../engine/hlineLevels'
import { CALC_BARS_DRAWINGS_NOTE, drawingFormWithheldNote, memberPaneDefinition, strategyBacktestNote, withInputActive } from '../builder/memberPane/memberPaneDefinition'
import { DRAW_ARGS } from '../builder/memberPane/outputDrawArgs'

const idOf = (n) => (plainNoteOf(n) || {}).id
const loss = (o) => objectLossNote({ verdict: 'partial', dropped: 5, attempted: 12, removes: [], readerNames: [], ...o })
const stop = (guard, message = 'why') => runtimeRunStopOf({ compute: { kind: 'runtime', outputs: { a: 0 } } },
  withColumnErrors({}, { a: { guard, message } })).sentence
const jsStop = (guard, message = 'line 3') => scriptRunStopOf({ compute: { kind: 'script', outputs: { a: 0 } }, plots: [{ key: 'a' }] },
  withColumnErrors({}, { a: { guard, message } }))
// (2026-12-29) a program's timeframe stop, from the engine's OWN clause (`intradayHtfRefusal`, the one decision)
const jsTfStop = (code, base) => jsStop('interpret:timeframe', `${REFUSALS['interpret:timeframe']} ${intradayHtfRefusal(code, base)}.`).sentence
const doc = (source) => memberPaneDefinition({ source, id: 'u_plain' }).definition.meta.disclosures

/** [the table's id, the note as its producer writes it] */
const PRODUCED = [
  ['drawings', loss({})],
  ['drawings', loss({ strategyDropped: 5 })],
  ['drawings', loss({ hiddenFamilies: ['label'] })],
  ['drawings', loss({ dropped: 0, readerNames: ['chart.point.*'] })],
  ['drawings', objectLossNote({ verdict: 'removes', removes: [{ what: 'delete' }], readerNames: [] }, { withheld: true })],
  ['drawings', withRenderDrops(null, { dropped: 3, held: 40 })],
  ['drawings', withRenderDrops(null, { dropped: 0, families: ['line'] })],
  ['drawings', withRenderDrops(null, { dropped: 0, familiesAll: ['box'] })],
  ...Object.values(NOT_SHOWN).map((cause) => ['drawings', withRenderDrops(null, { why: { a: notShownSentence(['line', 'label'], cause) } })]),
  ['drawings', withRenderDrops(null, { why: { a: partlyNotComputableSentence('label', 4) } })],
  ['drawings', withRenderDrops(null, { why: { a: notShownSentence(['table'], NOT_SHOWN.UNMEASURED) } })],
  ['drawings', withRenderDrops(null, { why: { a: stoppedRunSentence('division by zero', 'error') } })],
  ['drawings', withRenderDrops(null, { why: { a: stoppedRunSentence('a step', 'unmeasured') } })],
  ['drawings', withRenderDrops(null, { why: { a: runHalfRefusedSentence('pane:not-graded') } })],
  ['drawings', withRenderDrops(null, { why: { a: runtimeUnknownSentence({ served: false, reason: 'runtime:not-loaded' }) } })],
  ['drawings', heldDrawingsNote([{ family: 'line', evidence: ['x'] }])],
  ['drawings', { name: 'Drawings', note: CALC_BARS_DRAWINGS_NOTE }],
  ['alert', alertNoteForOutput({ kind: 'alertcondition', title: "Bull's flip" })[0]],
  ...Object.keys(FOLD_NOTES).map((c) => ['daily-request', foldNotesForOutput({ [c]: [1] })[0]]),
  ['depends:history', requirementNote('window_dependent', 4633)],
  ['depends:history', requirementNote('window_dependent', null)],
  ['depends:extreme', requirementNote('extreme_dependent', 500)],
  ['tables:scaled', { name: 'Tables', note: TABLES_FIT.memberNote }],
  ['no-backtest', strategyBacktestNote('off')],
  ['part:read-back', { name: 'Not drawn on this chart', note: drawingFormWithheldNote({ title: 'Level', line: 4 }) }],
  ['look:level', { name: 'Max', note: hlineNotReproducedNote({ title: 'Max', reason: 'r' }) }],
  ['part:not-drawn', { name: 'Max', note: hlineWithheldNote({ title: 'Max', reason: 'r' }) }],
  ...substitutionNotesFor('plot(syminfo.sector == "x" ? 1 : 0)').map((n) => ['source:classification', n]),
  ...randomNotesFor('//@version=6\nplot(math.random(0, 1))', { lexPine }).map((n) => ['source:random', n]),
  ['source:symbol', otherSymbolSourceNotesFor([{ ticker: 'SPY', spellings: ['AMEX'] }])[0]],
  ['source:breadth', otherSymbolSourceNotesFor([{ ticker: 'ADVN', spellings: ['USI'] }])[0]],
]

const CODED = [
  ...Object.entries(CHART_CLOCK_WITHHELD).map(([code, say]) => [null, code, say('30')]),
  ...LISTING_LATER_NOTES.map((code) => ['clock:from-listing', code, LISTING_UNVERIFIED_NOTE('W')]),
  ...LISTING_LATER_NOTES.map((code) => ['clock:early-bars', code, EARLY_BARS_PLAIN]),
  ['longer:forming', TF_LIVE_FORMING_CODE, TF_LIVE_FORMING_SENTENCE],
  ['loading:history', FIRST_PAGE_CODE, FIRST_PAGE_NOTE],
  ['index-history', INDEX_HISTORY_CODE, INDEX_HISTORY_NOTE],
  ['window:js', SCRIPT_WINDOW_CODE, scriptWindowSentence('2007-01-30', 5000)],
  ['window:last-bars', CALC_BARS_WINDOW_CODE, calcBarsWindowSentence(1000)],
  ['window:requests', CALC_BARS_REQUEST_GUARD, calcBarsRequestSentence(1000)],
  ['window:newest', CALC_BARS_FORMING_GUARD, calcBarsFormingSentence(1000)],
  ['running:short', ...Object.values(resetWindowNote({ window: 250, barsShort: 1200, barsShown: 5000, restarts: 2, event: null }))],
  ['running:never', ...Object.values(resetWindowNote({ window: 250, restarts: 0, event: null }))],
  ['newest:overnight', REQUEST_OVERNIGHT_GUARD, overnightSentence(['SPY'])],
  ['data:shorter-timeframe', FORMULA_LTF_GUARD, FORMULA_LTF_MESSAGE],
  ['data:late', OTHER_SYMBOL_REFUSAL.DATA_LATE, dataLateSentence({ ticker: 'X', lateFrom: '2026-12-01', lastUpdated: '2026-11-20', nextDue: '2026-11-30' })],
  ['data:dates', 'other-symbol:data-freshness', dataFreshnessSentence({ ticker: 'X', lastUpdated: '2026-12-19', nextDue: '2026-12-22', historyBegins: '2010-01-04' })],
  ['data:starts', 'other-symbol:before-held', otherSymbolBeforeHeldSentence('SPX', '2023-05-01')],
  ['data:uct-breadth', ...Object.values(breadthNotice([Object.values(DEEPVUE_READS)[0]]))],
]

const STOPS = [
  ['stop:script-error', runtimeErrorWords({ message: 'too high', bar: 3, barKnown: false }).sentence],
  ['computing:values', RUNTIME_COMPUTING_SENTENCE], ['computing:drawings', RUNTIME_DRAWINGS_COMPUTING_SENTENCE],
  ['computing:js', SCRIPT_COMPUTING_SENTENCE],
  ['wait:values', runtimeWaitingSentence('SPY')], ['wait:values', runtimeWaitingSentence('SPY,QQQ')],
  ['wait:drawings', runtimeDrawingsWaitingSentence('SPY')],
  ['stop:history-start', stop('runtime:history-start')], ['stop:time-budget', stop('runtime:time-budget')],
  ['stop:limit', stop('runtime:limit')], ['stop:no-answer', stop('runtime:worker-unresponsive')],
  ['stop:load-failed', stop('runtime:load-failed')], ['stop:off', stop('runtime:switched-off')], ['stop:killed', stop('runtime:killed')],
  ['stop:forming', stop('pane:forming-ungraded')], ['stop:failed', stop('runtime:failed')],
  ['stop:other-data-late', stop('runtime:request-lag')], ['stop:strategy-window', stop('runtime:strategy-start')],
  ['stop:other', stop('runtime:something-new')],
  ['stop:js-slow', jsStop('script:deadline').sentence], ['stop:js-work', jsStop('script:work-limit').sentence],
  ['stop:js-memory', jsStop('script:memory').sentence], ['stop:js-mistake', jsStop('script:syntax').sentence],
  ['stop:js-error', jsStop('script:runtime').sentence], ['stop:js-start', jsStop('script:sandbox-unavailable').sentence],
  ['stop:js-shorter-timeframe', jsTfStop('60', 'D')], ['stop:js-shorter-timeframe', jsTfStop('240', 'W')],
  ['stop:js-shorter-timeframe', jsTfStop('30', '60')], ['stop:js-uneven-timeframe', jsTfStop('60', '45')],
]

const every = [
  ...PRODUCED.map(([id, n]) => [id, { name: n.name, text: n.note }]),
  ...CODED.map(([id, code, text]) => [id, { name: `Time (${code})`, code, text }]),
  ...STOPS.map(([id, text]) => [id, { name: 'My script', text }]),
]

describe('each producer sentence has its plain line', () => {
  it.each(every.map(([id, n]) => [id || n.code, id, n]))('%s', (_label, id, n) => {
    expect(n.text && n.text.length).toBeGreaterThan(20)
    const p = plainNoteOf(n)
    expect(p, n.text).not.toBeNull()
    if (id) expect(p.id).toBe(id)
  })

  it('every other-symbol refusal has an entry', () => {
    const none = Object.values(OTHER_SYMBOL_REFUSAL).filter((code) => !plainNoteOf({ code, text: 'This indicator reads `ABC`: why' }))
    expect(none).toEqual([])
  })

  it('the notes a real script is saved with: a source that raises several', () => {
    const notes = doc('//@version=5\nindicator("t", overlay=true)\nplot(close, "C")\nalertcondition(close > open, title="Up")\nplot(ta.cum(volume), "Cum")\nbgcolor(close > request.security("AMEX:SPY", "D", close) ? color.red : na)\n')
    expect(notes.length).toBeGreaterThan(0)
    expect(notes.filter((n) => !plainNoteOf({ name: n.name, text: n.note }))).toEqual([])
  })

  it('a setting TradingView grays out', () => {
    const notes = []
    withInputActive([{ key: 'len', label: 'Length' }], [{ name: 'len', unread: 'why' }], { notes })
    expect(plainNoteOf({ name: notes[0].name, text: notes[0].note }).short).toBe('The setting "Length" stays active here where TradingView grays it out.')
  })
})

// A producer that builds its sentence inside a function nobody exports cannot be called from here, so its SOURCE is read:
// every fixed part the table looks for must be in one of the producers, as written (string joins and escapes undone).
describe('every fixed part the table looks for is still in a producer', () => {
  const DIR = path.resolve(process.cwd(), 'src/components/chart')
  const PRODUCERS = ['builder/memberPane/memberPaneDefinition.js', 'builder/memberPane/outputDrawArgs.js', 'engine/nativeRegistry.js', 'engine/hostLaneAsync.js',
    'engine/ast/interpret.js', 'engine/ast/objectLoss.js', 'engine/ast/symbolSubstitution.js', 'engine/ast/closedTable.json',
    'engine/pineFinancial.js', 'engine/runtime/tradeMarkers.js', 'engine/pineBreadth.js', 'engine/runtimeErrorText.js', 'engine/scriptColumns.js', 'engine/binder.js',
    'engine/jsLane/scriptStops.js', 'engine/hlineLevels.js', 'pane/AttachedPineDisclosures.jsx']
  const written = PRODUCERS.map((f) => fs.readFileSync(path.join(DIR, f), 'utf8')
    .replace(/['"`]\s*\n?\s*\+\s*['"`]/g, '').replace(/\\(['"`])/g, '$1')).join('\n')
  const OPEN_PRS = /^(?:stop:tv-start|tv-first-bar)/                 // their producer is on #6011
  const LIVE = new Set(every.map(([id]) => id).filter(Boolean))      // driven by the producer itself, above
  const parts = PLAIN_NOTES.filter((e) => e.has && !OPEN_PRS.test(e.id) && !LIVE.has(e.id)).flatMap((e) => e.has.map((h) => [e.id, h]))
  it('is not vacuous', () => {
    expect(parts.length).toBeGreaterThan(20)
    expect(written.includes('a sentence no producer writes')).toBe(false)
  })
  it.each(parts)('%s: %s', (_id, part) => { expect(written.includes(part)).toBe(true) })
})

describe('the lines made from a title, a date or a list', () => {
  it.each([
    [{ code: 'vwap:before-first-anchor', text: 'A value here counts from the last time its event happened. On this chart that first happens on March 3, 2024, so nothing is drawn before then.' }, 'Drawn from March 3, 2024, when its event first happens on this chart.'],
    [{ code: 'other-symbol:not-held', text: 'This indicator reads `ADVQ`: why' }, "ADVQ data is not available here, so what needs it is left out."],
    [{ code: 'other-symbol:not-held', text: 'This indicator reads `UCT_GEX_CALL_WALL`: why' }, 'Some data this indicator reads is not available here, so what needs it is left out.'],
    [{ name: 'x', text: 'This script also writes a fill between two plots, a background colour, which a script drawn bar by bar does not draw here yet. Its lines are drawn; those are not.' }, 'Not drawn yet: a fill between two plots, a background color.'],
    [{ name: 'request.earnings', text: 'This script reads `request.earnings`. It uses UCT earnings data, not TradingView\'s feed: each event is placed on the chart\'s bars as TradingView places it' }, "UCT earnings data is used, so some values can differ from TradingView's."],
    [{ name: 'Len', text: '`Len` also sets where a plot is drawn (its `offset`), so it is not offered as an adjustable setting here.' }, '"Len" can\'t be changed here. Edit it in the script and paste it again.'],
    [{ name: 'Base', text: '`Base` is drawn with a solid line: why.' }, '"Base" is drawn as a solid line, not in the script\'s own line style.'],
    [{ name: 'Base', text: '`Base` is drawn at the bar that computed it: why.' }, '"Base" is not shifted sideways the way the script asks.'],
    [{ name: 'Base', text: '`Base` is drawn, with one difference: why.' }, '"Base" is drawn with one difference from TradingView.'],
    [{ name: 'Base', text: `\`Base\` is drawn, with one difference: ${DRAW_ARGS.trackprice.note}.` }, '"Base" is drawn without the price line TradingView adds across the scale.'],
    [{ name: '`plot` (line 7)', text: `A \`plot\` on line 7: ${DRAW_ARGS.trackprice.note}.` }, 'The plot on line 7 is drawn without its price line across the scale.'],
    [{ name: '`plot` (line 7)', text: `A \`plot\` on line 7: ${DRAW_ARGS.show_last.why}.` }, "The plot on line 7 shows only its last bars on TradingView. We can't read how many."],
    [{ name: '`bgcolor` (line 34)', text: '`bgcolor` (line 34) takes its colour from running the script bar by bar, the way TradingView does.' }, "A background color (line 34) shows only from the symbol's first day, at the script's own settings."],
    [{ name: 'Arrows', text: '`Arrows` is not drawn: the colours of its up and down arrows are worked out in a way this engine could not read.' }, '"Arrows" is left out: this chart could not work out the colours of its arrows.'],
    [{ name: 'x', text: '`fill` (Max Level / hline 2) is not drawn: why.' }, 'The fill between "Max Level" and level 2 is left out: this chart can\'t draw it yet.'],
    [{ name: 'hline 1', text: '`hline 1`: style not reproduced: why.' }, "Level 1 is drawn as a plain line, not in the script's own style."],
  ])('%#', (n, said) => { expect(plainNoteOf(n).short).toBe(said) })
})

describe('the sentences of the open PRs', () => {
  const HEAD = 'This script depends on the bar it starts from, so it is drawn only from the first bar TradingView uses. '
  it.each([
    ['data:company-timeframe', { code: 'other-symbol:financial-timeframe', text: 'Days since the last report (`EV-FRD-D0`) is not served on a weekly chart (daily charts only), so it is left blank; the rest of this indicator still draws' }],
    ['tv-first-bar', { text: 'Calculated from Jan 2, 2025, the first bar TradingView uses on this chart.' }],
    ['stop:tv-start-short', { text: `not drawn on this chart (runtime:history-start): ${HEAD}That bar is older than the history loaded here, which starts on Jan 2, 2025.` }],
    ['stop:tv-start-view', { text: `not drawn on this chart (runtime:history-start): ${HEAD}In replay, on a fixed range of dates or with overnight trading shown, this chart does not hold the bars TradingView counts.` }],
    ['stop:tv-start', { text: `not drawn on this chart (runtime:history-start): ${HEAD}This symbol has too many gaps in its trading for us to be certain which bar that is.` }],
    ['trade-arrows:some', { name: 'Trade markers', text: 'Trade markers are left off 3 bars: two or more orders filled there at the same price, and the order TradingView stacks such markers in has not been measured yet.' }],
    ['trade-arrows:none', { name: 'Trade markers', text: "Trade markers are not drawn: at least one fill here comes from an order kind whose marker has not been measured on TradingView yet. The script's plots are not affected." }],
  ])('%s', (id, n) => { expect(idOf(n)).toBe(id) })
})

describe('the house words', () => {
  // the lines as a member reads them: every fixed one, and every composed one the producers above make
  const lines = [...new Set([
    ...PLAIN_NOTES.filter((e) => typeof e.short === 'string').map((e) => e.short),
    ...every.map(([, n]) => plainNoteOf(n)).filter(Boolean).map((p) => p.short),
  ])]
  it('is not vacuous', () => { expect(lines.length).toBeGreaterThan(120) })
  it.each(lines)('%s', (line) => {
    expect(line.length).toBeLessThan(110)
    expect(line).toMatch(/^["A-Z0-9].*\.$/)
    expect(line).not.toMatch(/[—–`]|\b(?:translate\w*|host|lane|na|withheld|refused|plotted|engine|runtime|compute\w*|guard|colou?r?s? ?=|colour\w*|grey\w*|centre\w*)\b/i)
    expect(line).not.toMatch(/\b[a-z-]+:[a-z]/)
  })
})

describe('what a line may not do', () => {
  it('⛔ a sentence that says a loss is never filed as "about"', () => {
    const said = every.filter(([, n]) => (plainNoteOf(n) || {}).tier === TIER.ABOUT).map(([id]) => id)
    expect(said).toEqual(['data:dates'])
  })
  it('⛔ a drawing note made of two losses says there is more', () => {
    const both = withRenderDrops(loss({}), { dropped: 3, held: 40 })
    expect(plainNoteOf({ name: 'Drawings', text: both.note }).short)
      .toBe("5 of 12 drawing steps aren't supported yet, so the drawings are incomplete. More is left out too.")
  })
  it('a note nobody wrote a line for has none, and so does one whose number cannot be read', () => {
    expect(plainNoteOf({ name: 'New', text: 'A sentence of tomorrow.' })).toBeNull()
    expect(plainNoteOf({ code: 'calc-bars:window', text: 'reworded without its count' })).toBeNull()
  })
})
