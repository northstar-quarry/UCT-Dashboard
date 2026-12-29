// ⭐ (2026-12-29) A JAVASCRIPT INDICATOR THAT READS A TIMEFRAME ITS CHART CANNOT MAKE says so in a member's words.
// ⚰️ A program reading 60-minute bars on a daily chart left this under the chart: "not drawn: a higher-timeframe read
// names a timeframe this engine cannot serve from the bars it was given '60' minutes is read from an intraday chart's
// own bars only, and these bars are 'D'" (the engine's record, two sentences run together, and the wrong direction).
// Held to the engine's OWN clauses (`intradayHtfRefusal`) and to a real run through the chart's lane.
import { describe, it, expect, beforeAll, beforeEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { scriptRunStopOf, timeframeStopWords } from './jsLane/scriptStops'
import { REFUSALS, intradayHtfRefusal } from './ast/interpret'
import { withColumnErrors } from './astColumns.js'
import { computeFor } from './nativeRegistry'
import { resetScriptColumns, warmScriptLane, scriptColumnsFor } from './scriptColumns'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'
import { definitionFromScript } from '../builder/authoring/jsScriptAnswer'
import './jsLane/install.js'

const HEAD = REFUSALS['interpret:timeframe']
const engineSays = (code, base) => `${HEAD} ${intradayHtfRefusal(code, base)}.`
const DOC = { compute: { kind: 'script', outputs: { a: 0 } }, plots: [{ key: 'a' }] }
const stopOf = (message) => scriptRunStopOf(DOC, withColumnErrors({}, { a: { guard: 'interpret:timeframe', message } }))

describe('the engine\'s own clause, in a member\'s words', () => {
  it('⭐ THE CASE: minutes read on a chart of a day or longer', () => {
    for (const [code, base] of [['60', 'D'], ['240', 'W'], ['5', 'M']]) {
      expect(timeframeStopWords(engineSays(code, base))).toBe(
        `it reads the ${code}-minute timeframe (\`bar.tf('${code}', ...)\`), and this chart's bars are a day or longer: `
        + `shorter bars cannot be made out of longer ones. It draws on a chart below ${code} minutes`)
    }
  })
  it('minutes read on a chart of longer minutes names the chart\'s own', () => {
    expect(timeframeStopWords(engineSays('30', '60'))).toBe(
      'it reads the 30-minute timeframe (`bar.tf(\'30\', ...)`), and this chart\'s bars are 60 minutes: '
      + 'shorter bars cannot be made out of longer ones. It draws on a chart below 30 minutes')
  })
  it('minutes this chart\'s bars do not divide', () => {
    expect(intradayHtfRefusal('60', '45')).toContain('not a whole number')            // the engine still says it this way
    expect(timeframeStopWords(engineSays('60', '45'))).toBe(
      'it reads the 60-minute timeframe (`bar.tf(\'60\', ...)`), and this chart\'s 45-minute bars do not fit into it evenly. '
      + 'It draws on a chart whose minutes divide 60')
  })
  it('⛔ CONTROLS: a clause nobody wrote words for, and the same minutes as the chart, keep the engine\'s message', () => {
    const other = `${HEAD} a read cannot sit inside a daily read.`
    expect(timeframeStopWords(other)).toBe(other)
    const same = `${HEAD} '60' minutes is not above this '60' minute chart.`
    expect(timeframeStopWords(same)).toBe(same)                                       // never "shorter" of equal bars
    expect(intradayHtfRefusal('60', '15')).toBe(null)                                 // and a read the chart serves has no clause
  })
  it('the strip\'s sentence is those words, with nothing of the engine\'s record in it', () => {
    const s = stopOf(engineSays('60', 'D'))
    expect(s.guard).toBe('interpret:timeframe')
    expect(s.sentence).toBe('not drawn: it reads the 60-minute timeframe (`bar.tf(\'60\', ...)`), and this chart\'s bars are a day or longer: '
      + 'shorter bars cannot be made out of longer ones. It draws on a chart below 60 minutes')
    expect(s.sentence).not.toMatch(/higher-timeframe|this engine|these bars are 'D'/)
  })
  it('the server says the same of a table\'s column (one sentence, two lanes)', () => {
    const py = fs.readFileSync(path.resolve(process.cwd(), '..', 'api/services/alert_user_series.py'), 'utf8')
    const at = py.indexOf('def script_lower_timeframe_why')
    expect(at).toBeGreaterThan(0)
    const body = py.slice(at, at + 2400)
    for (const part of ['shorter bars cannot be made out of longer ones', 'It draws on a chart below %s minutes', 'the %s-minute timeframe', "`bar.tf('%s', ...)`"]) {
      expect(body.includes(part), part).toBe(true)
    }
  })
})

describe('a real program through the chart\'s own lane', () => {
  const HOURLY = `indicator({ name: 'Hourly', pane: 'price', timeframes: ['60'], outputs: { h: { type: 'line' } },
    compute(bar) { return { h: bar.tf('60', 'close') } } })`
  const bars = Array.from({ length: 60 }, (_, i) => ({ t: new Date(Date.UTC(2026, 0, 5 + i)).toISOString().slice(0, 10), o: 10 + i, h: 11 + i, l: 9 + i, c: 10.5 + i, v: 100 }))
  const ctxOf = (tf) => ({ sym: 'AAPL', tf, symbol: { ticker: 'AAPL', exchange: 'NASDAQ' }, newestBarIsForming: false,
    historyFromListing: false, exchangeOf: () => null, secondary: new Map(), hostPane: 'x' })
  let def
  beforeAll(async () => {
    await warmScriptLane()
    const Q = await loadSandbox()
    def = definitionFromScript({ source: HOURLY, data: [] }, runScript(Q, HOURLY, { bars: bars.slice(-1), data: {} }).meta, { id: 'u_hourly000001' })
  })
  beforeEach(() => resetScriptColumns())

  it('on a daily and a weekly chart it is not drawn, and says why in those words', () => {
    for (const tf of ['D', 'W']) {
      const s = scriptRunStopOf(def, scriptColumnsFor(def, bars, {}, ctxOf(tf), computeFor))
      expect(s && s.sentence, tf).toMatch(/^not drawn: it reads the 60-minute timeframe .*It draws on a chart below 60 minutes$/)
    }
  })
})
