// (2026-12-22) FIVE HELPER TRIGGERS (three, then eventStats and divergence for the asks their new options serve), read by the browser's RegExp. The server is what reads helperTable.json
// gated[<row>].when (script_js_conversation.gated_tools: Python's `re` on lower-cased text, the row's `unless` words
// taken out first), but the file ships in the app bundle: every trigger must compile here, hold no lookbehind (a syntax
// error for the whole chunk on older iPhones), and give the answers the server gives. The asks are
// tests/fixtures/js_helper_gate_asks.json, the ones tests/test_js_helper_gate_asks.py reads.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import TABLE from './jsLane/helperTable.json'

const DOC = JSON.parse(fs.readFileSync(path.resolve(globalThis.process.cwd(), '..', 'tests/fixtures/js_helper_gate_asks.json'), 'utf8'))
const TRADE = JSON.parse(fs.readFileSync(path.resolve(globalThis.process.cwd(), '..', 'tests/fixtures/js_trade_gate_asks.json'), 'utf8'))
const named = (row, ask) => {
  const g = TABLE.gated[row]
  const low = String(ask).toLowerCase()
  return new RegExp(g.when).test(g.unless ? low.replace(new RegExp(g.unless, 'g'), ' ') : low)
}

describe('a helper is offered in the member\'s own words', () => {
  it('the rows, each with enough asks both ways', () => {
    expect(Object.keys(DOC.rows).sort()).toEqual(['cells', 'divergence', 'eventStats', 'placed', 'seasonality', 'swings', 'trade.stop', 'uses'])
    expect(Object.keys(DOC.held).sort()).toEqual(['divergence', 'eventStats', 'linefill', 'rank', 'trade.results', 'volumeProfile'])
    for (const [row, asks] of Object.entries(DOC.rows)) {
      expect(TABLE.gated[row], row).toBeTruthy()
      expect(asks.yes.length, row).toBeGreaterThanOrEqual(8)
      expect(asks.no.length, row).toBeGreaterThanOrEqual(8)
    }
  })
  for (const [row, asks] of Object.entries(DOC.rows)) {
    it(`${row}: every ask that names it in plain words is offered it`, () => {
      expect(asks.yes.filter((ask) => !named(row, ask))).toEqual([])
    })
    it(`CONTROL ${row}: an ask near it in words that wants something else is not`, () => {
      expect(asks.no.filter((ask) => named(row, ask))).toEqual([])
    })
  }
  it('CONTROL: a row that was not widened keeps refusing these (line fill, result per trade, event stats, divergence, volume profile, rank)', () => {
    for (const [row, asks] of Object.entries(DOC.held)) expect(asks.filter((ask) => named(row, ask)), row).toEqual([])
  })
  it('the stop steer is never told without the trade model', () => {
    const asks = [...Object.values(DOC.rows).flatMap((r) => [...r.yes, ...r.no]), ...Object.values(DOC.held).flat(), ...TRADE.yes, ...TRADE.no]
    const told = asks.filter((ask) => named('trade.stop', ask))
    expect(told.length).toBeGreaterThanOrEqual(DOC.rows['trade.stop'].yes.length)
    expect(told.filter((ask) => !named('trade.enter', ask))).toEqual([])
    expect(TRADE.no.filter((ask) => named('trade.stop', ask))).toEqual([])
  })
  it('a stop added in a later turn of a backtest is steered, a time stop is not (the turns are joined by newlines)', () => {
    const first = 'backtest buying the golden cross and selling the death cross'
    expect(named('trade.stop', first)).toBe(false)
    expect(named('trade.stop', first + '\nadd a stop 5% under the entry')).toBe(true)
    expect(named('trade.stop', 'add a stop 5% under the entry')).toBe(false)   // CONTROL: no backtest
    expect(named('trade.stop', first + '\nmake the time stop 15 bars')).toBe(false)
  })
  it('no trigger holds a lookbehind, every one compiles and is lower case', () => {
    for (const [row, g] of Object.entries(TABLE.gated)) {
      for (const key of ['when', 'unless']) {
        const rx = g[key]
        if (rx === undefined) continue
        expect(rx.includes('(?<'), `${row} ${key}`).toBe(false)
        expect(() => new RegExp(rx), `${row} ${key}`).not.toThrow()
        const plain = rx.split('\\S').join('')   // [\s\S] is the one upper-case escape in use
        expect(plain, `${row} ${key}`).toBe(plain.toLowerCase())
      }
    }
  })
})
