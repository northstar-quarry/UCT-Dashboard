// `time(tf, n)` and `time_close(tf, n)`, `n` worked out as the script runs: a bar back, or one still to come, counted on the exchange's calendar
// (`hist-check-949`: Pine 6, NYSE:RDDT, 1D, 694 days). (2026-12-27)
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { paste, openDoor, closeDoor } from './memberDoorRun.js'

beforeAll(openDoor)
afterAll(closeDoor)
const HERE = path.resolve(process.cwd(), '..')
const drawn = JSON.parse(fs.readFileSync(path.join(HERE, 'tests', 'fixtures', 'vendor', 'harness', 'hist-check-949-rddt-1d-2026-12-27.json'), 'utf8'))
const days = drawn.bars.rows.map(([t, o, h, l, c, v]) => ({ t, o, h, l, c, v }))
const at = new Map(days.map((b, i) => [b.t, i]))
const lines = fs.readFileSync(path.join(HERE, 'tools', 'visual_conformance', 'probes', 'hist-check-949.pine'), 'utf8').split(/\r?\n/)
const head = lines.filter((l) => !l.startsWith('plot(')).join('\n')
const asked = lines.filter((l) => l.startsWith('plot(')).map((l, k) => [`b${k + 1}`, l, k])
const ask = (src) => paste(src, { bars: days, symbol: { ticker: 'RDDT', exchange: 'NYSE', tickerid: 'NYSE:RDDT', securityType: 'Stock' }, exchangeOf: () => 'NYSE' })

describe('hist-check-949, as TradingView drew it', () => {
  it.each(asked.filter(([n]) => n !== 'b17'))('%s: %s', (name, line, k) => {
    const p = ask(`${head}\n${line}\n`)
    expect(p.ok, p.reason).toBe(true)
    expect(p.errors).toEqual({})
    const off = drawn.plotValues.rows.slice(0, 692).map((r) => [r[0], r[k + 1], p.plots[0][at.get(r[0])]])
      .filter(([, w, g]) => (w === null ? Number.isFinite(g) : !Number.isFinite(g) || Math.abs(g - w) > 1e-6 * Math.max(1, Math.abs(w))))
    expect(off).toEqual([])
  })
})

it('a count written out in the third place is the bars back, not a zone', () => {
  const of = (v) => { const p = ask(`//@version=6\nindicator("t")\nplot((${v} - time) / 3600000)\n`); expect(p.ok, p.reason).toBe(true); return [p.plots[0][5], p.plots[0][300]] }
  expect(of('time("D", "", -1)')).toEqual(of('time("D", -1)'))
  expect(of('time("D", "", -1)')).toEqual([96, 24])
  expect(of('time("D", "", 2)')).toEqual([-48, -96])
  expect(of('time("", "0930-1600", 2)')).toEqual([-48, -96])
  expect(of('time("D", "", "America/New_York")')).toEqual([0, 0])
})
it('a count set by `:=` moves; a text in that place is still a session', () => {
  const p = ask('//@version=6\nindicator("t")\nvar int k = 0\nk := close > open ? -1 : 3\nplot((time("", k) - time) / 3600000)\n')
  expect([p.plots[0][5], p.plots[0][300]]).toEqual([-72, -120])
  const s = ask('//@version=6\nindicator("t")\nf(int a) => a > 9 ? "0930-1600" : "0800-1600"\ns = f(bar_index)\nplot(na(time("", s)) ? 0 : 1)\n')
  expect([s.ok, s.plots[0][5], s.plots[0][300]]).toEqual([true, 1, 1])
})
it('⛔ a session with bars still to come is refused, never drawn without the count', () => {
  expect(ask('//@version=6\nindicator("t")\nplot(time("", "0930-1600", -(bar_index % 3)))\n').ok).toBe(false)
  expect(ask('//@version=6\nindicator("t")\nplot(time("", "0930-1600", -2))\n').ok).toBe(false)
})
