// app/src/components/chart/engine/__tests__/strFormat.vendor.test.js
//
// ─── ⭐⭐ `str.format` — READ OFF THE VENDOR'S OWN TEXT (C15, objects-triage step 13) ─
//
// Every expectation here is a TradingView string or a TradingView length, never a
// belief about MessageFormat:
//
//   A  the grammar the translator admits, and what it refuses BY NAME;
//   B  `{N}` over a number, against the ten labels of
//      `liquidation-levels-rddt-1d-2026-09-28.json` — each label's own `y` IS the
//      number its `{1}` printed, so the vendor supplies both sides of the check;
//   C  `{N,number,#.##}`, against the length the vendor measured on 300 SPY bars
//      (`w3-format-spy-1d-2026-09-22.json`, F12);
//   D  what no capture pins is WITHHELD, and the withheld object is not drawn;
//   E  the whole capture through the member door: liquidation-levels MATCHES.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

import {
  compileMessagePattern, formatMessageNumber, messageDateText,
} from '../pineTextFormat.js'
import { gradeCapture, loadCapture, HARNESS_DIR } from './vendorHarness/harness'
import { buildObjectLane, runObjectLane } from '../runtime/objectLane.js'
import { OBJECT_STATUS, formatNumber } from '../objectRuntime'
import { toRenderState } from '../objectRenderState'

const LIQ = 'liquidation-levels-rddt-1d-2026-09-28'
const liqCapture = () => {
  const loaded = loadCapture(path.join(HARNESS_DIR, `${LIQ}.json`))
  if (!loaded.capture) throw new Error(`${LIQ}: ${loaded.reason}`)
  return loaded.capture
}
const W3 = JSON.parse(fs.readFileSync(
  path.resolve(process.cwd(), '../tests/fixtures/vendor/w3-format-spy-1d-2026-09-22.json'), 'utf8'))

describe('A — the pattern grammar: what a capture pins is admitted, the rest refused by name', () => {
  it('⭐ literal text and `{N}` slots, in order', () => {
    const c = compileMessagePattern('+{0}x: {1}', 2)
    expect(c).toEqual({ ok: true, parts: [{ lit: '+' }, { arg: 0 }, { lit: 'x: ' }, { arg: 1 }] })
  })

  it('⭐ a number pattern is kept as it is written; a word is the pattern it stands for (`hist-check-39`, `-40`)', () => {
    const fmt = (p) => { const c = compileMessagePattern(p, 1); return c.ok ? c.parts[0].fmt : c.why }
    expect(['{0,number,#.##}', '{0,number, #.##}', '{0, number, percent}', '{0,number}', '{0,number,#,###}'].map(fmt))
      .toEqual(['#.##', ' #.##', 'percent', '#,##0.###', '#,###'])
  })

  it('⭐ an apostrophe quotes (`hist-check-39`)', () => {
    const text = (p) => { const c = compileMessagePattern(p, 1); return c.ok ? c.parts.map((x) => (x.lit === undefined ? '5' : x.lit)).join('') : c.why }
    expect(text("it's {0} o'clock")).toBe('its {0} oclock')
    expect(text("it''s {0} o''clock '{0}'")).toBe("it's 5 o'clock {0}")
  })

  it('⛔ what no reading shows is refused, each under its own name', () => {
    const why = (p, n = 1) => compileMessagePattern(p, n).why
    expect(why('{0')).toBe('format:brace')
    expect(why('0}')).toBe('format:brace')
    expect(why('{1}')).toBe('format:index')
    expect(why('{x}')).toBe('format:element')
    expect(why('{0,choice,0#a}')).toBe('format:element:choice')
    expect(why("{0,number,'x'#}")).toBe("format:number-pattern:'x'#")
    // a date is the bar-by-bar run's to print
    expect(why('{0,date,short}')).toBe('format:element:date')
    expect(compileMessagePattern('{0,date,short}', 1, { dates: true })).toEqual({ ok: true, parts: [{ arg: 0, date: 'M/d/yy' }] })
    expect(compileMessagePattern('{0,date,longer}', 1, { dates: true }).why).toBe('format:date-pattern:longer')
    expect(compileMessagePattern('{0,date,yyyy Q}', 1, { dates: true }).why).toBe('format:date-pattern:yyyy Q')
    // ⛔ CONTROL — the refusals are not the whole answer
    expect(compileMessagePattern('no slots at all', 0)).toEqual({ ok: true, parts: [{ lit: 'no slots at all' }] })
  })
})

describe('`hist-check-562` — the four styles of a date and of a time, a blank one, and spaces around the words', () => {
  it('17 of 17 labels', () => {
    const d = JSON.parse(fs.readFileSync(path.join(HARNESS_DIR, 'hist-check-562-rddt-1d-2026-12-24.json'), 'utf8'))
    const at = { a: Date.UTC(2024, 0, 5, 15, 7, 9), b: Date.UTC(2023, 10, 25, 3, 40, 0), 'int(na)': NaN, time: d.bars.rows.at(-1)[0] * 1000 }
    const said = [...d.source.text.matchAll(/put\((\d+), str\.format\("([^"]*)", (.+)\)\)/g)].map(([, k, p, of]) => {
      const read = compileMessagePattern(p, 1, { dates: true })
      expect(read.ok, p).toBe(true)
      return [Number(k), read.parts.map((x) => (x.lit !== undefined ? x.lit : messageDateText(at[of], x.date))).join('')]
    })
    const theirs = d.objects.records.labels.map((l, k) => [k, l.t])
    expect(said).toHaveLength(17)
    expect(said).toEqual(theirs)
  })
})

describe('B2 — every text of `hist-check-39` and `hist-check-40`, by the formatter alone', () => {
  const labelsOf = (n) => JSON.parse(fs.readFileSync(path.join(HARNESS_DIR, `hist-check-${n}-rddt-1d-2026-12-22.json`), 'utf8'))
  const num = (s) => (s.trim() === 'none' ? NaN : s.trim().split('+').reduce((x, y) => x + Number(y), 0))
  const callText = (kind, body) => {
    if (kind === 'tostring') {
      const k = body.indexOf(',')
      const f = body.slice(k + 1).trim()
      return formatNumber(num(body.slice(0, k)), f.startsWith('format.') ? f.slice(7) : JSON.parse(f))
    }
    const [, p, rest] = /^"([^"]*)",\s*(.*)$/.exec(body)
    const args = rest.split(',')
    const read = compileMessagePattern(p, args.length, { dates: true })
    if (!read.ok) return read.why
    return read.parts.map((x) => (x.lit !== undefined ? x.lit : /^\s*"/.test(args[x.arg]) ? JSON.parse(args[x.arg])
      : x.date ? messageDateText(num(args[x.arg]), x.date) : formatMessageNumber(num(args[x.arg]), x.fmt))).join('')
  }
  it('⭐⭐⭐ the 53 rows of number and date texts, character for character', () => {
    const cap = labelsOf(40)
    const labels = cap.objects.records.labels
    let rows = 0
    for (const line of cap.source.text.split('\n')) {
      const m = /label\.new\(bar_index, (\d+), (.*)\)$/.exec(line)
      if (!m || !/^str\.(tostring|format)\(/.test(m[2]) || m[2].includes('pick')) continue
      const got = [...m[2].matchAll(/str\.(tostring|format)\(((?:"[^"]*"|[^()"])*)\)/g)].map((c) => callText(c[1], c[2]))
      expect(got.join('|'), m[2].slice(0, 90)).toBe(labels.find((l) => l.y === Number(m[1])).t)
      rows += 1
    }
    expect(rows).toBeGreaterThanOrEqual(52)
  })
})

describe('B3 — `{N}` and a pattern read the exact binary value, a tie to the even digit', () => {
  it('⭐⭐ `hist-check-39`, and where `str.tostring` of the same number parts from it', () => {
    for (const [n, fmt, message, tostring] of [
      [0.125, '#.##', '0.12', '0.13'], [1234.565, '#.##', '1234.57', '1234.57'], [-0.001, '#.##', '-0', '0'], [0.5, '#', '0', '1'], [2.5, '#', '2', '3'],
      [-2.55, '#.0', '-2.5', '-2.6'],
    ]) {
      expect(formatMessageNumber(n, fmt), `${n} ${fmt}`).toBe(message)
      expect(formatNumber(n, fmt), `${n} ${fmt}`).toBe(tostring)
    }
    expect([0.0005, 1.0005, -0.0004, 1000000, 2.0625, 999.9996].map((n) => formatMessageNumber(n))).toEqual(['0.001', '1', '-0', '1,000,000', '2.062', '1,000'])
    expect([[2.5, 'integer'], [3.5, 'integer'], [12.5, 'percent'], [-0.005, 'percent'], [-3.46, 'currency']].map(([n, f]) => formatMessageNumber(n, f)))
      .toEqual(['2', '4', '1,250%', '-0%', '-$3.46'])
  })
  it('⛔ a number past every digit is held back', () => expect(formatMessageNumber(1e21)).toBeNull())
})

describe('B — `{N}` over a number, against the ten liquidation-levels labels', () => {
  const labels = liqCapture().objects.records.labels

  it('⛔ the fixture is the one this was written against', () => {
    expect(labels).toHaveLength(10)
    expect(labels.map((l) => l.t)).toContain('+5x: 120.426')
  })

  it('⭐⭐ every label: its `{1}` is its own `y`, formatted — three decimals, rounded, trimmed', () => {
    // `str.format("+{0}x: {1}", i_x, level)` and the label sits AT `level`, so the
    // vendor's record carries the exact number its text printed.
    const LEVERAGE = [5, 10, 20, 50, 100]
    for (const [i, l] of labels.entries()) {
      const sign = i < 5 ? '+' : '-'
      const lev = LEVERAGE[i % 5]
      const ours = `${sign}${formatMessageNumber(lev)}x: ${formatMessageNumber(l.y)}`
      expect(ours, `label ${l.id}`).toBe(l.t)
    }
  })

  it('⛔ CONTROL — the rule is ROUNDING at three: truncation, two or four decimals all miss', () => {
    const y = labels[0].y                                  // 120.42566666666667 → "120.426"
    expect(Math.trunc(y * 1000) / 1000).not.toBe(Number(labels[0].t.split(': ')[1]))
    expect(y.toFixed(2)).not.toBe(labels[0].t.split(': ')[1])
    expect(y.toFixed(4)).not.toBe(labels[0].t.split(': ')[1])
  })
})

describe('C — `{N,number,#.##}`, against the vendor\'s F12 lengths on 300 SPY bars', () => {
  it('⭐⭐ every bar the vendor answered: our rendering has the vendor\'s length', () => {
    const rows = W3.rows.filter((r) => Number.isFinite(r.F12_len_str_format))
    expect(rows.length).toBe(300)
    for (const r of rows) {
      const s = formatMessageNumber(r.close, '#.##')
      expect(s, `bar ${r.bar_index} close ${r.close}`).not.toBeNull()
      expect(s.length, `bar ${r.bar_index} close ${r.close} → ${s}`).toBe(r.F12_len_str_format)
    }
    // ⛔ NON-VACUITY: the fixture exercises both a trimmed and an integer close
    expect(new Set(rows.map((r) => r.F12_len_str_format))).toEqual(new Set([3, 5, 6]))
  })
})

describe('D — through the drawing lane', () => {
  const LF = String.fromCharCode(10)
  const Q = String.fromCharCode(34)
  const N = 30
  const BARS = Array.from({ length: N }, (_, i) => ({
    t: 1700000000 + i * 86400, o: 100, h: 104, l: 96, c: 100 + i / 8, v: 1000000,
  }))
  const SERIES = ['o', 'h', 'l', 'c', 'v'].map((k) => Float64Array.from(BARS.map((b) => b[k])))
  const run = (expr) => {
    const src = `//@version=5${LF}indicator(${Q}t${Q}, overlay = true)${LF}`
      + `if barstate.islast${LF}    label.new(bar_index, close, str.format(${Q}v {0}${Q}, ${expr}))${LF}`
    const lane = buildObjectLane(src, { tf: 'D', newestBarIsForming: false, bars: BARS })
    expect(lane.ok, lane.ok ? '' : `refused ${(lane.refusal || {}).guard}`).toBe(true)
    const r = runObjectLane(lane, { bars: N, series: SERIES, confirmed: true, readTime: (i) => BARS[i].t })
    expect(r.status, r.reason).toBe(OBJECT_STATUS.OK)
    const state = toRenderState(r.live, { bars: BARS.map((b) => ({ ...b })), tf: 'D' })
    return { r, state, held: r.live.filter((o) => o.family === 'label') }
  }

  it('⭐ a pinned value is drawn with the vendor\'s text', () => {
    const { held, state } = run('close')                    // 103.625 at the last bar
    expect(held.map((o) => o.props.text)).toEqual(['v 103.625'])
    expect(state.labels.map((l) => l.text)).toEqual(['v 103.625'])
  })

  it('⭐ a thousand is grouped, a sum is one number, and a true/false is a word', () => {
    expect(run('close * 100').state.labels.map((l) => l.text)).toEqual(['v 10,362.5'])
    // ⚰️ a `+` was read as joined text, so this printed "v 103.625100"; and a condition printed "1"
    expect(run('close + open').state.labels.map((l) => l.text)).toEqual(['v 203.625'])
    expect(run('close > open').state.labels.map((l) => l.text)).toEqual(['v true'])
  })
  it('⛔ a number past every digit is HELD, NOT DRAWN, and the run says how many', () => {
    const { r, held, state } = run('close * 1e20')
    expect(held).toHaveLength(1)
    expect(held[0].props.text).toBeNull()
    expect(state.labels).toHaveLength(0)
    expect(state.dropped.label).toBe(1)
    expect(Object.keys(r.stats.textsWithheldWhy)).toEqual(['format:magnitude-uncaptured'])
  })
})

describe('E — the whole capture, through the member door', () => {
  it('⭐⭐ liquidation-levels: ten labels, every text, every plot — MATCH', () => {
    const { verdict } = gradeCapture(liqCapture())
    expect(verdict.objects.verdict, verdict.objects.reason).toBe('MATCH')
    const labels = verdict.objects.counts.find((c) => c.family === 'labels')
    expect(labels).toMatchObject({ vendor: 10, ours: 10 })
    expect(verdict.objects.texts.find((t) => t.family === 'labels text').agree).toBe(true)
    expect(verdict.verdict, verdict.reason).toBe('MATCH')
  }, 60000)
})
