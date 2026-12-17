// ⭐⭐ (2026-12-16, roadmap phase 3 item 7) A RANKED TABLE OVER SEVERAL SYMBOLS, by the worked example the writer is
// handed (`capability-ranked`, api/data/js_capability_examples.json), run here on symbols whose returns are known by
// construction. The server's exemplar test runs it with no other symbol in hand, where every row is a dash: that proves
// it does not crash, and nothing about its ranking.
import { describe, it, expect, beforeAll } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { loadSandbox, runScript } from './jsLane/jsSandbox.js'
import './jsLane/install.js'

const BANK = JSON.parse(fs.readFileSync(path.resolve(globalThis.process.cwd(), '..', 'api/data/js_capability_examples.json'), 'utf8'))
const SRC = BANK.programs.find((p) => p.id === 'capability-ranked').source
const N = 120
const BARS = Array.from({ length: N }, (_, i) => ({ t: 1700000000 + i * 86400, o: 100, h: 101, l: 99, c: 100, v: 1000 }))
// each symbol's close 63 bars before the last is 100, and its last close is 100 + GAIN: its 63-bar return IS its gain in percent
const GAIN = { XLK: 12, XLF: -4, XLE: 30, XLV: 0, XLI: 7.5, XLY: -11, XLP: 2, XLU: 5 }
const column = (ticker, from = 0) => BARS.map((_, i) => (i < from ? null : i === N - 1 ? 100 + GAIN[ticker] : 100))
let Q
beforeAll(async () => { Q = await loadSandbox() })

const tableOf = (inputs, short = {}) => {
  const r = runScript(Q, SRC, { bars: BARS, inputs, reads: { symbols: Object.keys(GAIN), timeframes: [],
    read: (key) => { const t = String(key).split('|')[0]; return { v: column(t, short[t] || 0) } } } })
  const tables = r.drawings.filter((d) => d.kind === 'table' || d.cells)
  expect(tables).toHaveLength(1)
  // a drawn table holds its cells flat, row by row: this one is three columns wide
  const cells = tables[0].cells
  expect(cells.length % 3).toBe(0)
  const raw = []
  for (let i = 0; i < cells.length; i += 3) raw.push(cells.slice(i, i + 3).map((c) => c.props))
  return { rows: raw.map((row) => row.map((c) => c.text)), raw }
}

describe('the ranked-table example ranks', () => {
  it('⭐ eight symbols, best first, each with its own return to one decimal', () => {
    const { rows } = tableOf({})
    expect(rows[0]).toEqual(['#', 'Symbol', '63-bar return'])
    expect(rows.slice(1).map((r) => r[1])).toEqual(['XLE', 'XLK', 'XLI', 'XLU', 'XLP', 'XLV', 'XLF', 'XLY'])
    expect(rows.slice(1).map((r) => r[2])).toEqual(['+30.0%', '+12.0%', '+7.5%', '+5.0%', '+2.0%', '+0.0%', '-4.0%', '-11.0%'])
    expect(rows.slice(1).map((r) => r[0])).toEqual(['1', '2', '3', '4', '5', '6', '7', '8'])
  })
  it('the member\'s settings are read: rows shown, and gains and losses in their two colours', () => {
    const { rows, raw } = tableOf({ top: 3, upCol: '#00ff00', downCol: '#ff0000' })
    expect(rows.slice(1).map((r) => r[1])).toEqual(['XLE', 'XLK', 'XLI'])
    expect(raw[1][2].text_color).toBe('#00FF00')
    expect(raw[1][1].text_color).not.toBe('#00FF00')                       // (the symbol's own cell is not painted)
    expect(tableOf({ upCol: '#00ff00', downCol: '#ff0000' }).raw[8][2].text_color).toBe('#FF0000')
  })
  it('⛔ a symbol with too little history is last with a dash, never ranked as 0%', () => {
    // XLE's bars start 20 bars before the end: fewer than the 64 closes a 63-bar return needs
    const { rows } = tableOf({}, { XLE: N - 20 })
    expect(rows[rows.length - 1].slice(1)).toEqual(['XLE', '-'])
    expect(rows[1][1]).toBe('XLK')
    // CONTROL: with a lookback its history covers, the same symbol is ranked on its number again
    const short = tableOf({ lookback: 10 }, { XLE: N - 20 }).rows
    expect(short[0][2]).toBe('10-bar return')
    expect(short[1].slice(1)).toEqual(['XLE', '+30.0%'])
  })
})
