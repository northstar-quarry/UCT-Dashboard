// app/src/components/chart/builder/editor/jsWrittenElsewhere.js
//
// ─── A WORD FROM SOMEWHERE ELSE (2026-12-30) ────────────────────────────────────────────────────────
//
// THE GAP. The first line many people type is Pine's: `close`, `ta.sma(close, 20)`, `nz(x)`, `plot(...)`. The sandbox
// answers "'close' is not defined", which is true and no help. Every one of those words has one spelling here.
//
// WHAT THIS IS. The word that was not defined, and the sentence that says how a program here writes it. Used only when
// the sandbox has already said the word is not defined, so a variable of the member's own with that name never meets it.
// ⛔ Every form named here runs: `jsWrittenElsewhere.test.js` puts each one through the real sandbox.
import { nearest } from './nearestName'
import { taHelpers } from './jsApi'
import { settingNamesOf } from './programText'

const PRICES = ['open', 'high', 'low', 'close', 'volume', 'time', 'hl2', 'hlc3', 'ohlc4']
const DRAWN = 'What compute returns is what is drawn: declare it in outputs, then return a value for it on each bar. '

/** `{word: [the sentence, the forms in it that must run]}`. A form is an expression inside compute(bar). */
export const WORDS = Object.freeze({
  ta: ["The helpers are on the bar: bar.ta.sma('close', 20).", ["bar.ta.sma('close', 20)"]],
  math: ['JavaScript spells it with a capital: Math.max(a, b).', ['Math.max(1, 2)']],
  nz: ['Write value ?? 0: it is 0 where there is no value.', ["bar.past('close', 1) ?? 0"]],
  na: ['"No value" is null here: test for it with value === null, and return null to draw nothing.', ["bar.past('close', 1) === null"]],
  plot: [`${DRAWN}A line is average: { type: 'line' } in outputs, and return { average: ... }.`, []],
  plotshape: [`${DRAWN}A shape is signal: { type: 'marker', shape: 'triangleUp', position: 'below' }, and return { signal: true } on the bars to mark.`, []],
  plotchar: [`${DRAWN}A character is star: { type: 'marker', char: '★' }, and return { star: true } on the bars to mark.`, []],
  plotarrow: [`${DRAWN}An arrow is push: { type: 'arrow' }, and return a number: up above 0, down below.`, []],
  plotcandle: [`${DRAWN}Candles are mine: { type: 'candles' }, and return { mine: { open, high, low, close } }.`, []],
  hline: ["A fixed level is an output: level: { type: 'hline', price: 50 }. Nothing is returned for it.", []],
  bgcolor: [`${DRAWN}A shaded bar is shade: { type: 'background', color: '#2962ff22' }, and return { shade: true } on the bars to shade.`, []],
  barcolor: [`${DRAWN}A coloured candle is paint: { type: 'barcolor', color: '#2962ff' }, and return { paint: true } on the bars to colour.`, []],
  fill: [`${DRAWN}A fill is band: { type: 'fill', between: ['upper', 'lower'] }, between two outputs.`, []],
  label: ["Drawings are on the bar, each with a name first: bar.label('top', bar.index, bar.high, 'Top').", ["bar.label('top', bar.index, bar.high, 'Top')"]],
  line: ["Drawings are on the bar, each with a name first: bar.line('base', bar.index, bar.low, bar.index, bar.high).", ["bar.line('base', bar.index, bar.low, bar.index, bar.high)"]],
  box: ["Drawings are on the bar, each with a name first: bar.box('zone', bar.index, bar.high, bar.index, bar.low).", ["bar.box('zone', bar.index, bar.high, bar.index, bar.low)"]],
  table: ["A table is one call with all its rows: bar.table('stats', null, [['RSI', 55]]).", ["bar.table('stats', null, [['RSI', 55]])"]],
  polyline: ["Drawings are on the bar, each with a name first: bar.polyline('path', [[bar.index, bar.low], [bar.index, bar.high]]).", ["bar.polyline('path', [[bar.index, bar.low], [bar.index, bar.high]])"]],
  alert: ["An alert is on the bar: bar.alert('Crossed at ' + bar.close).", ["bar.alert('Crossed at ' + bar.close)"]],
  alertcondition: ["An alert is on the bar: call bar.alert('your words') on the bars it should go off.", ["bar.alert('your words')"]],
  strategy: ["Trades are on the bar: bar.trade.enter('long') and bar.trade.exit().", ["bar.trade.enter('long')", 'bar.trade.exit()']],
  input: ["Settings are declared in inputs: { length: { type: 'int', default: 20 } }, and read as bar.input.length.", []],
  request: ["Another symbol is bar.symbol('SPY'), listed in symbols: ['SPY']; a higher timeframe is bar.tf('W'), listed in timeframes: ['W'].", []],
  security: ["Another symbol is bar.symbol('SPY'), listed in symbols: ['SPY']; a higher timeframe is bar.tf('W'), listed in timeframes: ['W'].", []],
  syminfo: ['The chart’s symbol is bar.ticker.', ['bar.ticker']],
  ticker: ['The chart’s symbol is bar.ticker.', ['bar.ticker']],
  bar_index: ['This bar’s place is bar.index, and bar.count is how many bars there are.', ['bar.index', 'bar.count']],
  last_bar_index: ['The last bar’s place is bar.count - 1, and bar.isLast says when it is this one.', ['bar.count - 1', 'bar.isLast']],
  barstate: ['The first and last bars are bar.isFirst and bar.isLast.', ['bar.isFirst', 'bar.isLast']],
  color: ["A colour is written as hex: '#26a69a', or '#26a69a55' to see through it.", []],
  str: ["Text is JavaScript’s: bar.close.toFixed(2), or 'RSI ' + value.", ['bar.close.toFixed(2)']],
  array: ['A list is JavaScript’s: const list = [], list.push(x), list.length. One kept from bar to bar goes in bar.state.', ['(bar.state.list ??= []).push(1)']],
  matrix: ['A table of numbers is a list of lists: const m = [[1, 2], [3, 4]], read as m[row][column].', ['[[1, 2], [3, 4]][1][0]']],
  session: ["Trading hours: bar.inSession('0930-1600').", ["bar.inSession('0930-1600')"]],
  timeframe: ['How far apart the bars are is bar.session.minute === null on a daily chart or longer. A higher timeframe is read with bar.tf.', ['bar.session.minute === null']],
  crossover: ["Crosses are on the bar: bar.ta.crossover('close', 'open').", ["bar.ta.crossover('close', 'open')"]],
  crossunder: ["Crosses are on the bar: bar.ta.crossunder('close', 'open').", ["bar.ta.crossunder('close', 'open')"]],
  bars: ["compute runs once for each bar. An earlier bar is bar.past('close', 1), or bar.close[1].", ["bar.past('close', 1)", 'bar.close[1]']],
  candles: ["compute runs once for each bar. An earlier bar is bar.past('close', 1), or bar.close[1].", ["bar.past('close', 1)"]],
  console: ['Use bar.log(value): it is read beside each bar under “Look inside a bar”.', ['bar.log(bar.close)']],
})
const NO_PAGE = 'A program runs in a sealed box with no page, network or timers. UCT’s data is read with bar.data(id), another symbol with bar.symbol(ticker).'
const PAGE = ['fetch', 'XMLHttpRequest', 'WebSocket', 'window', 'document', 'localStorage', 'navigator', 'setTimeout', 'setInterval', 'requestAnimationFrame', 'require', 'process', 'axios']

const NOT_DEFINED = /'([A-Za-z_$][\w$]*)' is not defined/

/** How this lane writes the word the sandbox did not know, as a sentence, or '' when it is not one of these. */
export function writtenElsewhereHint(error, source) {
  const m = NOT_DEFINED.exec(String((error && error.message) || ''))
  if (!m) return ''
  const word = m[1]
  const text = String(source || '')
  if ((settingNamesOf(text) || []).includes(word)) return `${word} is a setting of this program: read it as bar.input.${word}.`
  if (word === 'bar') return 'compute is handed the bar: write compute(bar) { ... }.'
  if (PRICES.includes(word)) return `Prices are read from the bar: bar.${word}. To a helper, give the name: bar.ta.sma('${word === 'time' ? 'close' : word}', 20).`
  if (Object.hasOwn(WORDS, word)) return WORDS[word][0]
  if (PAGE.includes(word)) return NO_PAGE
  const helper = taHelpers().map((r) => r.name).find((n) => n === word)
  if (helper) return `The helpers are on the bar: bar.ta.${helper}(...).`
  const declared = [...text.matchAll(/\b(?:const|let|var|function)\s+([A-Za-z_$][\w$]*)/g)].map((x) => x[1])
  const near = nearest(word, declared)
  return near && near !== word ? `Did you mean ${near}?` : ''
}

export const PINE_TEXT_HINT = 'This is Pine Script, and this box runs JavaScript. Start a new indicator and paste it into Chat there: UCT reads Pine as it is.'
