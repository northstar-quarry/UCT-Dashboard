// ENGINE 154: what `timeframe.*` and `syminfo.*` say inside a request (the REQUESTED bars' timeframe and symbol; `main_period` and
// `main_tickerid` the chart's), and a ticker a function makes, beside `hist-check-605`, `-606` and `-607` (NYSE:RDDT 1D, 694 bars).
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import path from 'node:path'
import { loadCapture } from '../../__tests__/vendorHarness/harness.js'
import { toProductBars } from '../../__tests__/vendorHarness/ourSide.js'
import { translatePine } from '../../ast/pine.js'
import { paste, openDoor, closeDoor } from './memberDoorRun.js'

beforeAll(openDoor)
afterAll(closeDoor)

const DIR = path.resolve(process.cwd(), '..', 'tests/fixtures/vendor/harness')
const capture = (n) => loadCapture(path.join(DIR, `hist-check-${n}-rddt-1d-2026-12-24.json`)).capture
const RDDT = { ticker: 'RDDT', exchange: 'NYSE', tickerid: 'NYSE:RDDT', securityType: 'Stock' }
const BARS = toProductBars(capture(607))
/** SPY as TradingView gave it bar by bar in `hist-check-607` A10 (its close; nothing here reads more of it). */
const SPY = (() => {
  const cap = capture(607)
  const k = 1 + cap.study.plots.findIndex((p) => p.title === 'A10')
  return cap.plotValues.rows.map((r, i) => ({ ...BARS[i], o: r[k], h: r[k], l: r[k], c: r[k] }))
})()
const door = (source) => paste(source, { bars: BARS, tf: 'D', symbol: RDDT, supply: { SPY } })
const script = (...lines) => ['//@version=6', 'indicator("t")', ...lines].join('\n')
const last = (...lines) => {
  const p = door(script(...lines))
  expect(p.ok, p.ok ? '' : JSON.stringify(p.declined || p.reason)).toBe(true)
  expect(p.errors).toEqual({})
  return p.plots[0].at(-1)
}
const refused = (...lines) => {
  let p
  try { p = door(script(...lines)) } catch (err) { return err.message }
  return p.ok ? Object.values(p.errors).map((e) => e.message).join(' ') : `${p.guard} ${(p.declined && p.declined.why) || ''} ${p.reason}`
}

/** Each plot of a capture as a script of its own: `[title, bars that differ]`, asked only of `titles`. */
const graded = (n, titles, from = 0) => {
  const cap = capture(n)
  const lines = cap.source.text.split('\n')
  const head = lines.filter((l) => !l.startsWith('plot('))
  const plots = lines.filter((l) => l.startsWith('plot('))
  return cap.study.plots.flatMap(({ title }, k) => {
    if (titles && !titles.includes(title)) return []
    const p = door([...head, plots[k]].join('\n'))
    if (!p.ok) return [[title, `refused: ${(p.declined && p.declined.why) || p.reason}`]]
    if (Object.keys(p.errors).length) return [[title, JSON.stringify(p.errors)]]
    const off = cap.plotValues.rows.filter((r, i) => {
      if (i < from) return false
      const [want, got] = [r[k + 1], p.plots[0][i]]
      return want === null ? !Number.isNaN(got) : !(Math.abs(got - want) <= 1e-6 * Math.max(1, Math.abs(want)))
    })
    return [[title, off.length]]
  })
}
const clean = (rows) => rows.filter(([, off]) => off !== 0)

describe('the timeframe inside a request is the requested one', () => {
  it('hist-check-605: its flags, number, text, length and choices, 18 readings', () => {
    const rows = graded(605)
    expect(rows).toHaveLength(18)
    expect(clean(rows)).toEqual([])
  })
  it('and the chart\'s own outside it, on either side of the request', () => {
    expect(last('f() => timeframe.isweekly ? 1 : 0', 'plot(f() * 10 + request.security(syminfo.tickerid, "W", f()))')).toBe(1)
    expect(last('f() => timeframe.in_seconds()', 'plot(request.security(syminfo.tickerid, "W", f()) - f())')).toBe(604800 - 86400)
  })
  it('several days or weeks are that many times one, asked by name or from inside the request (608 A18 to A21)', () => {
    const cap = loadCapture(path.join(DIR, 'hist-check-608-imo-1d-2026-12-25.json')).capture
    const read = (k) => [...new Set(cap.plotValues.rows.map((r) => r[k]))]
    expect([18, 19, 20, 21].map(read)).toEqual([[259200], [1209600], [259200], [1209600]])
    for (const [tf, n] of [['3D', 259200], ['2W', 1209600]]) {
      expect(last('', `plot(timeframe.in_seconds("${tf}"))`), tf).toBe(n)
      expect(last('f() => timeframe.in_seconds()', `plot(request.security(syminfo.tickerid, "${tf}", f()))`), tf).toBe(n)
    }
  })
  it('a length asked of a named timeframe is that one\'s, in a request too', () => {
    expect(last('f(t) => timeframe.in_seconds(t)', 'plot(request.security(syminfo.tickerid, "W", f("60")))')).toBe(3600)
    expect(last('f(t) => timeframe.in_seconds(t)', 'plot(request.security(syminfo.tickerid, "W", f(timeframe.period)))')).toBe(604800)
    expect(last('f(t) => timeframe.in_seconds(t)', 'plot(request.security(syminfo.tickerid, "W", f("")))')).toBe(604800)
  })
})

describe('the symbol inside a request is the requested one', () => {
  it('hist-check-606: its name, exchange and id, asked of SPY and of the chart\'s own by week', () => {
    // (the first week is not over on the first bar of SPY as it is held here)
    expect(clean(graded(606, ['A1', 'A2', 'A3', 'A4', 'A5', 'A6', 'A8', 'A9', 'A17'], 5))).toEqual([])
  })
  it('hist-check-606: its tick, point value, currency and root, which both exchanges TradingView calls AMEX answer alike (608)', () => {
    expect(clean(graded(606, ['A11', 'A12', 'A13', 'A14', 'A16']))).toEqual([])
  })
  it('main_tickerid stays the chart\'s, in the run and on the page', () => {
    for (const force of ['', 'var n = 0\nn += 1\n']) {
      expect(last(`${force}plot(request.security("AMEX:SPY", "D", syminfo.main_tickerid == "NYSE:RDDT" ? 1 : 0)${force ? ' + 0 * n' : ''})`)).toBe(1)
      expect(last(`${force}plot(request.security("AMEX:SPY", "D", syminfo.tickerid == "AMEX:SPY" ? 1 : 0)${force ? ' + 0 * n' : ''})`)).toBe(1)
    }
    const page = translatePine(script('plot(request.security("AMEX:SPY", "D", syminfo.main_tickerid == "NYSE:RDDT" ? 1 : 0))'), { strict: true })
    expect(page.ok).toBe(false)
    expect(translatePine(script('plot(request.security(syminfo.tickerid, "W", syminfo.main_tickerid == "NYSE:RDDT" ? 1 : 0))'), { strict: true }).ok).toBe(true)
  })
  it('a name of a symbol handed out of a request is a text', () => {
    expect(last('s = request.security("AMEX:SPY", "D", syminfo.prefix)', 'plot(s == "AMEX" ? str.length(s) : 0)')).toBe(4)
  })
  it('what is not held of the other symbol is refused by name, never the chart\'s', () => {
    expect(refused('f() => str.length(syminfo.sector)', 'plot(request.security("AMEX:SPY", "D", f()))')).toMatch(/syminfo\.sector/)
    expect(refused('f() =>', '    t = syminfo.type', '    t == "stock" ? 1 : 0', 'plot(request.security("AMEX:SPY", "D", f()))')).toMatch(/syminfo\.type/)
  })
})

describe('a ticker a function makes', () => {
  it('hist-check-607: from the chart\'s symbol, a parameter, a session handed in, and SPY by three spellings', () => {
    expect(clean(graded(607, ['A1', 'A2', 'A3', 'A4', 'A5', 'A7', 'A8', 'A10', 'A11', 'A12', 'A14']))).toEqual([])
    // (SPY's bars are held from the chart's first day on, so its previous week is there from the second week)
    expect(clean(graded(607, ['A6'], 10))).toEqual([])
  })
  it('prices adjusted another way stay refused, a dividend\'s and none', () => {
    expect(refused('plot(request.security(ticker.new("AMEX", "SPY", session.regular, adjustment.dividends), "D", close))')).toMatch(/pine:|adjust/)
    expect(refused('h(a) => request.security(ticker.modify(syminfo.tickerid, adjustment = a), "D", low)', 'plot(h(adjustment.none))')).toMatch(/pine:|adjust/)
    expect(refused('h(s) => request.security(ticker.modify(syminfo.tickerid, s), "D", low)', 'plot(h(session.extended))')).toMatch(/pine:|session/)
  })
})

describe('a number written with a test is a number', () => {
  it('its past before the first bar, and before a request\'s first bar, is missing and not 0', () => {
    expect(door(script('x = close > open ? 1 : 0', 'plot(nz(x[1], 5))')).plots[0][0]).toBe(5)
    expect(door(script('x = close > open', 'plot(nz(x[1] ? 1 : 0, 5))')).plots[0][0]).toBe(0)
    expect(door(script('x = close > open', 'plot(not x[1] ? 7 : 5)')).plots[0][0]).toBe(7)
    expect(door(script('f() => close > open ? 1 : 0', 'plot(nz(request.security(syminfo.tickerid, "W", f()), 5))')).plots[0][0]).toBe(5)
    expect(door(script('[a, b] = request.security(syminfo.tickerid, "W", [close > open ? 1 : 0, close > open])', 'plot(nz(a, 5) * 10 + (b ? 1 : 0))')).plots[0][0]).toBe(50)
  })
})
