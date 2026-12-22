// (2026-12-22) THE TRADE MODEL'S TRIGGER, read by the browser's RegExp. The server is what reads
// helperTable.json gated['trade.enter'].when (script_js_conversation.gated_tools, Python's `re`, on lower-cased text), but
// the file ships in the app bundle: it must compile here, hold no lookbehind (a syntax error for the whole chunk on older
// iPhones), and give the answers the server gives. The asks are tests/fixtures/js_trade_gate_asks.json, the ones
// tests/test_js_trade_gate_asks.py reads.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import TABLE from './jsLane/helperTable.json'

const ASKS = JSON.parse(fs.readFileSync(path.resolve(globalThis.process.cwd(), '..', 'tests/fixtures/js_trade_gate_asks.json'), 'utf8'))
const WHEN = TABLE.gated['trade.enter'].when
const named = (ask) => new RegExp(WHEN).test(String(ask).toLowerCase())

describe("the trade model's trigger reads an entry with a way out", () => {
  it('THE CASE: the three asks it missed', () => {
    for (const ask of ['opening range breakout on the 5 minute chart, go long above the range and get out by the close',
      'intraday VWAP reclaim model, long on the reclaim, flat by 4pm', 'ORB signals with entries and exits marked']) {
      expect(ASKS.yes).toContain(ask)
      expect(named(ask), ask).toBe(true)
    }
  })
  it('every ask that enters and leaves a position names it', () => {
    expect(ASKS.yes.length).toBeGreaterThanOrEqual(12)
    expect(ASKS.yes.filter((ask) => !named(ask))).toEqual([])
  })
  it('CONTROL: a marker, an alert, a level or a sizing table does not', () => {
    expect(ASKS.no.length).toBeGreaterThanOrEqual(12)
    expect(ASKS.no.filter((ask) => named(ask))).toEqual([])
  })
  it('a later turn may open with the side (the turns are joined by newlines)', () => {
    expect(named('vwap reclaim arrows on the 5 minute chart')).toBe(false)
    const later = 'long above the opening range high and sell on a close back inside it'
    expect(named(later)).toBe(true)
    expect(named('vwap reclaim arrows on the 5 minute chart\n' + later)).toBe(true)
    expect(named('how ' + later)).toBe(false)   // CONTROL: 'how long above ...' is a duration
  })
  it('it holds no lookbehind and the result format keeps the same trigger', () => {
    expect(WHEN.includes('(?<')).toBe(false)
    expect(WHEN).toBe(WHEN.toLowerCase())
    expect(TABLE.gated.fmt.when).toBe(WHEN)
  })
})
