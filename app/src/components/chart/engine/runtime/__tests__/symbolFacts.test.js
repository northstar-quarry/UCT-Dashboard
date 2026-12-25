// app/src/components/chart/engine/runtime/__tests__/symbolFacts.test.js
//
// ⭐⭐ ENGINE 152 — WHAT A SCRIPT ASKS ABOUT A SYMBOL, line by line beside TradingView (`hist-check-459` / `462`): `syminfo.ticker(symbol)` and
// `syminfo.prefix(symbol)`, a text with no exchange (`na`), the case of its letters, a symbol setting, and the facts of the chart's own symbol.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { paste, openDoor, closeDoor } from './memberDoorRun.js'

beforeAll(openDoor)
afterAll(closeDoor)

const HARNESS = path.resolve(process.cwd(), '..', 'tests/fixtures/vendor/harness')
const load = (id) => {
  const cap = JSON.parse(fs.readFileSync(path.join(HARNESS, `hist-check-${id}-1d-2026-12-24.json`), 'utf8'))
  const said = new Map(cap.study.plots.map((p) => [p.title, new Set(cap.plotValues.rows.map((r) => r[cap.plotValues.fields.indexOf(p.id)]))]))
  const bars = cap.bars.rows.slice(-30).map(([t, o, h, l, c, v]) => ({ t: new Date(t * 1000).toISOString().slice(0, 10), o, h, l, c, v }))
  return { lines: cap.source.text.split('\n'), said, bars }
}
// the loop is what puts a script on the lane that runs it bar by bar
const LOOP = ['float k = 0.0', 'for i = 0 to 1', '    k += i']
const answer = ({ lines, bars }, title) => {
  const kept = lines.filter((l) => !l.startsWith('plot(') || l.endsWith(`, "${title}")`))
  return paste([...kept, ...LOOP, 'plot(k, "K")'].join('\n'), { bars })
}

describe('a symbol, asked line by line (the test door is NASDAQ:AAPL; no line of 459 kept here depends on the chart)', () => {
  const facts = load('459-rddt')
  const asked = load('462-aapl')
  it.each([
    ...['A1', 'A2', 'A3', 'A4', 'B1', 'B2', 'B3', 'B4', 'B5', 'B6', 'B7', 'B8', 'C4'].map((t) => ['459', facts, t]),
    ...['A2', 'A3', 'B1', 'B2', 'C1', 'C2', 'D1', 'D2', 'D3', 'D4', 'E1', 'E2', 'E3', 'E4', 'E5', 'E6', 'F1', 'F2', 'F3', 'F4', 'F5', 'F6'].map((t) => ['462', asked, t]),
  ])('%s %#', (_id, cap, title) => {
    const run = answer(cap, title)
    expect(run.ok, `${title}: ${run.reason}`).toBe(true)
    expect(cap.said.get(title).size).toBe(1)
    expect(new Set(run.plots[0]), title).toEqual(cap.said.get(title))
  })
  it('⛔ the exchange of a symbol setting typed without one is not known here: refused by name, never guessed', () => {
    const run = answer(asked, 'A5')
    expect(run.ok).toBe(false)
    expect(run.reason).toContain('`syminfo.prefix(symbol)`')
  })
})
