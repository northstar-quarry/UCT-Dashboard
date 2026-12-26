// ⭐⭐ (engine 156) A SCRIPT DRAWS THE SAME WHICHEVER OF OUR TWO ENGINES DRAWS IT.
//
// The page engine folds a script to formulas, the run steps it bar by bar. Small scripts are written here from a grammar (variables of the script, `var` or
// not, written again and in blocks, functions with a name and a past of their own, windows, conditions) and each is drawn twice: as pasted, and with a loop
// added that only the run can draw. Where the two differ one of them is wrong, and it is wrong silently. The first 10,000 found a dozen faults, each then read
// on TradingView (`hist-check-669` to `-679`, below) or plain from the language: a blank or a 0 where the script says a number, and two scripts of a
// dozen lines that never finished building.
//
// ⛔ A difference on the FIRST BAR alone is allowed, and only the page's blank: a `var` read before the line that writes it (`runningValues`).
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { toProductBars } from '../../__tests__/vendorHarness/ourSide.js'
import { paste, openDoor, closeDoor, walk } from './memberDoorRun.js'

beforeAll(openDoor)
afterAll(closeDoor)

const LOOP = 'zzq = array.new_float(0)\nfor zzi = 0 to bar_index % 3\n    array.push(zzq, zzi)\nplot(array.size(zzq))\n'
const N = 160
const bars = walk(11, N)
const long = walk(11, 900)
const LATE = 480 // a multiple of every `bar_index % n` above
const missing = (x) => !Number.isFinite(x)
const same = (a, b) => (missing(a) ? missing(b) : !missing(b) && Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a)))

/** The script number `seed`: always the same one. */
export function scriptOf(seed) {
  let s = seed * 7919 + 17
  const R = () => { s = (s * 1103515245 + 12345) % 2147483648; return s / 2147483648 }
  const pick = (a) => a[Math.floor(R() * a.length)]
  const lines = []
  const vars = []
  const fns = []
  let n = 0
  const cond = (names) => pick([() => 'close > open', () => `bar_index % ${pick([2, 3, 5])} == 0`, () => `${num(names, 0)} > ${num(names, 0)}`,
    () => 'close > close[1]', () => 'timeframe.isdaily', () => 'barstate.islast'])()
  const call = (names, d) => { const f = pick(fns); return `${f.n}(${Array.from({ length: f.k }, () => num(names, d - 1)).join(', ')})` }
  const num = (names, d) => {
    const leaf = [() => pick(['close', 'open', 'high', 'low', 'hl2', 'close[1]', 'high[2]']), () => String(pick([1, 2, 3, 5, 10])),
      ...(names.length ? [() => pick(names), () => pick(names), () => `${pick(names)}[1]`, () => `nz(${pick(names)}[1], close)`] : [])]
    if (d <= 0) return pick(leaf)()
    return pick([...leaf, () => `(${num(names, d - 1)} ${pick(['+', '-', '*'])} ${num(names, d - 1)})`,
      () => `(${cond(names)} ? ${num(names, d - 1)} : ${num(names, d - 1)})`, () => `math.max(${num(names, d - 1)}, ${num(names, d - 1)})`,
      () => `ta.${pick(['sma', 'ema', 'highest', 'lowest', 'rma', 'wma'])}(${num(names, d - 1)}, ${pick([2, 3, 5])})`, () => `ta.change(${num(names, d - 1)})`,
      ...(fns.length ? [() => call(names, d), () => call(names, d), () => call(names, d)] : [])])()
  }
  const steps = 4 + Math.floor(R() * 5)
  for (let i = 0; i < steps; i += 1) {
    const w = R()
    if (w < 0.3 || !vars.length) {
      const v = `v${n += 1}`
      const held = R() < 0.35
      lines.push(`${held ? 'var ' : ''}float ${v} = ${held ? pick(['0.0', '1.0', 'close', 'na']) : num(vars, 2)}`)
      vars.push(v)
    } else if (w < 0.5) {
      const f = `f${n += 1}`
      const k = Math.floor(R() * 3)
      const ps = ['p', 'q'].slice(0, k)
      const inn = [...ps, ...vars]
      if (R() < 0.5) lines.push(`${f}(${ps.join(', ')}) => ${num(inn, 2)}`)
      else {
        lines.push(`${f}(${ps.join(', ')}) =>`)
        const own = R() < 0.3 && vars.length ? pick(vars) : 'a'
        lines.push(`    ${R() < 0.35 ? 'var ' : ''}float ${own} = ${num(inn.filter((x) => x !== own), 1)}`)
        if (R() < 0.6) { lines.push(`    if ${cond([...inn, own])}`); lines.push(`        ${own} := ${num([...inn, own], 1)}`) }
        lines.push(`    ${num([...inn, own, own], 2)}`)
      }
      fns.push({ n: f, k })
    } else if (w < 0.72) lines.push(`${pick(vars)} := ${num(vars, 2)}`)
    else {
      lines.push(`if ${cond(vars)}`)
      lines.push(`    ${pick(vars)} := ${num(vars, 2)}`)
      if (R() < 0.4) { lines.push('else'); lines.push(`    ${pick(vars)} := ${num(vars, 1)}`) }
    }
  }
  vars.forEach((v) => lines.push(`plot(${v})`))
  if (fns.length) lines.push(`plot(${call(vars, 1)})`)
  return `//@version=${pick([5, 6])}\nindicator("t")\n${lines.join('\n')}\n`
}

const differences = (src) => {
  const page = paste(src, { bars })
  const run = paste(src + LOOP, { bars })
  if (!page.ok || !run.ok) return [`not built: ${page.reason || ''} ${run.reason || ''}`]
  const out = []
  for (let p = 0; p < page.plots.length; p += 1) {
    for (let t = 0; t < N; t += 1) {
      const [a, b] = [page.plots[p][t], run.plots[p][t]]
      if (same(a, b) || (t === 0 && missing(a))) continue
      out.push(`plot ${p} bar ${t}: page ${a}, run ${b}`)
      break
    }
  }
  return out
}

describe('scripts written from the grammar', () => {
  // each of these was drawn wrong, or never ended, before engine 156
  it.each([230, 239, 281, 361, 503, 654, 713, 740, 754, 810, 850, 879, 1379, 2974, 3116, 3702, 5482, 7055, 7065, 7718])('script %i', (seed) => {
    expect(differences(scriptOf(seed)), scriptOf(seed)).toEqual([])
  }, 60000)
  const from = Number(process.env.TWO_ENGINES_FROM || 3000)
  const count = Number(process.env.TWO_ENGINES_COUNT || 120)
  it(`…and ${count} more from ${from}`, () => {
    const wrong = {}
    for (let i = from; i < from + count; i += 1) { const d = differences(scriptOf(i)); if (d.length) wrong[i] = d }
    expect(wrong).toEqual({})
  }, 600000)
})

describe('on a chart that starts later than the listing', () => {
  // ⭐⭐ A number shown there is the one the whole history gives, or it is not shown. ⛔ Asked of the page's own documents, and of those the run draws from
  // the listing. A script the page ROUTES to the run (`paneGate.js::runtimeRouteOf`: two values that feed each other) starts at the first bar loaded, as
  // TradingView does on an intraday chart, and is measured elsewhere (C23).
  const wrongNumbers = (src, mustBuild = false) => {
    const all = paste(src, { bars: long })
    const late = paste(src, { bars: long.slice(LATE), listing: false })
    if (mustBuild && !all.ok) return [`not built: ${all.reason}`]
    if (!all.ok || !late.ok) return []
    if (late.def.compute.kind === 'runtime' && !late.def.meta.runtimeHistory) return []
    return late.plots.flatMap((col, p) => {
      const t = col.findIndex((v, i) => !missing(v) && !(Math.abs(v - all.plots[p][i + LATE]) <= 2e-3 * Math.max(1, Math.abs(v))))
      return t < 0 ? [] : [`plot ${p} bar ${t}: ${col[t]}, by the whole history ${all.plots[p][t + LATE]}`]
    })
  }
  it.each([
    ['a value made from its own past through another', 'v2 = close\nv1 = 1.0\nif bar_index % 3 == 0\n    v1 := nz(v2[1], close)\nv2 := ta.change(v2 + v1)\nplot(v1)\nplot(v2)'],
    ['read both ways', 'var float m = 0.0\nm := close > open ? (m + close) / 2 : m[1]\nplot(m)'],
    ['a latch on its own past', 'var float v = 0.0\nif 1.0 > v[1]\n    v := close\nplot(v)'],
  ])('%s', (_name, body) => { expect(wrongNumbers(`//@version=6\nindicator("t")\n${body}\n`, true)).toEqual([]) })
  it('60 scripts of the grammar', () => {
    const wrong = {}
    for (let i = 100; i < 160; i += 1) { const w = wrongNumbers(scriptOf(i)); if (w.length) wrong[i] = w }
    expect(wrong).toEqual({})
  }, 300000)
})

describe('and as TradingView draws it', () => {
  describe.each([669, 670, 671, 672, 673, 674, 676, 678, 679])('hist-check-%i', (n) => {
    const cap = JSON.parse(readFileSync(path.resolve(process.cwd(), `../tests/fixtures/vendor/harness/hist-check-${n}-rddt-1d-2026-12-25.json`), 'utf8'))
    const own = toProductBars(cap)
    const lines = cap.source.text.split('\n')
    const symbol = { ticker: 'RDDT', exchange: 'NYSE', tickerid: 'NYSE:RDDT', securityType: 'Stock' }
    it.each([['page', ''], ['run', LOOP]])('by the %s, every plot on every day', (lane, extra) => {
      const wrong = []
      cap.study.plots.forEach(({ title }, k) => {
        // each plot alone, so that one the page hands to the run does not take the others with it
        const p = paste(`${lines.filter((l) => !/^plot\(/.test(l) || l.includes(`"${title}"`)).join('\n')}\n${extra}`, { bars: own, symbol })
        if (!p.ok) { wrong.push(`${title}: ${p.reason}`); return }
        const at = cap.plotValues.rows.findIndex((r, i) => !same(r[k + 1] == null ? NaN : r[k + 1], p.plots[0][i]))
        if (at >= 0) wrong.push(`${title} day ${at}: TradingView ${cap.plotValues.rows[at][k + 1]}, here ${p.plots[0][at]}`)
      })
      expect(cap.plotValues.rows.length).toBe(694)
      expect(wrong).toEqual([])
    }, 120000)
  })
})
