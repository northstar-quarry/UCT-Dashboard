// ⭐⭐ ENGINE 156 — THE PAGE AND THE RUN DRAW ONE SCRIPT THE SAME, over the wider grammar (`wideScripts.js`). A script is drawn by the page's formula where
// the page can write one, and bar by bar where it cannot (`LOOP` makes it so): a number that differs between the two is wrong in one of them. The named
// scripts are the shapes the comparison found, each read on TradingView (`hist-check-676`, `-678`, `-679`) or plain from the language.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { paste, openDoor, closeDoor, walk } from './memberDoorRun.js'
import { wideScriptOf, eachPlotAlone } from './wideScripts.js'

beforeAll(openDoor)
afterAll(closeDoor)

const N = 330
const bars = walk(23, N)
const LOOP = '\nzzq = array.new_float(0)\nfor zzi = 0 to bar_index % 3\n    array.push(zzq, zzi)\nplot(array.size(zzq))\n'
const missing = (v) => v == null || Number.isNaN(v)
const same = (a, b) => (missing(a) ? missing(b) : !missing(b) && Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a), Math.abs(b)))
const byThePage = (r) => r.ok && r.def.compute.kind !== 'runtime'

/** Every plot the page itself draws, against the run: `{ compared, wrong }`. */
function compare(src) {
  let run = null
  let compared = 0
  const wrong = []
  eachPlotAlone(src).forEach((one, k) => {
    const page = paste(one, { bars })
    if (!byThePage(page)) return
    run = run || paste(src + LOOP, { bars })
    if (!run.ok) return
    compared += 1
    for (let t = 1; t < N; t += 1) {
      if (same(page.plots[0][t], run.plots[k][t])) continue
      wrong.push(`plot ${k} bar ${t}: page ${page.plots[0][t]}, run ${run.plots[k][t]}`)
      break
    }
  })
  return { compared, wrong }
}

const script = (body, version = 5) => `//@version=${version}\nindicator("t")\n${body}\n`
const PAIR = 't2(p) =>\n    [p, p * 2]\n[a, b] = t2(close)\n'

describe('the shapes it found', () => {
  // `[want]` is worked out here from the bars, so that both engines being wrong together is seen too
  const up = (b) => b.c > b.o
  it.each([
    ['a value of a pair, written again', `${PAIR}b := open\nx = 1.0\nif close > open\n    x := b\nplot(x)`, (b) => (up(b) ? b.o : 1)],
    ['…read before that line', `${PAIR}x = close > open ? b : 0.0\nb := open\nplot(x)`, (b) => (up(b) ? b.c * 2 : 0)],
    ['…added to', `${PAIR}b += 1\nx = close > open ? b : 0.0\nplot(x)`, (b) => (up(b) ? b.c * 2 + 1 : 0)],
    ['a value of a switch, written again', 's = switch input.string("a", "m")\n    "a" => close\n    => open\ns := high\nx = 0.0\nif close > open\n    x := s\nplot(x)', (b) => (up(b) ? b.h : 0)],
    ['a request for a pair, written again', '[h, l] = request.security(syminfo.tickerid, "D", [high, low])\nh := l\nx = 0.0\nif close > open\n    x := h\nplot(x)', (b) => (up(b) ? b.l : 0)],
    ['a count of something that never happened', 'plot(ta.barssince(volume > 1e15) > 3 ? 1 : 0)', () => 0],
    ['…named first', 'n = ta.barssince(volume > 1e15)\nplot(3 <= n ? 1 : 0)', () => 0],
    ['…before it first happens', 'n = ta.barssince(bar_index == 10)\nplot(n > 5 ? 1 : 0)', (_b, i) => (i > 15 ? 1 : 0)],
    ['…with a stated answer for never', 'plot(nz(ta.barssince(bar_index == 10), 1000) > 5 ? 1 : 0)', (_b, i) => (i < 10 || i > 15 ? 1 : 0)],
    ['a latch on its own third bar back', 'x = 1.0\nif x[3] > 0 or bar_index % 5 == 0\n    x := close\nplot(x)', null],
    ['a held value read inside the making of another', 'float v2 = close\nfloat v1 = 0.0\nif close > open\n    v1 := v2[1]\nv2 := nz(v1[1]) + v2\nplot(v1)\nplot(v2)', null],
  ])('%s', (_name, body, want) => {
    const src = script(body)
    for (const extra of ['', LOOP]) {
      const r = paste(src + extra, { bars })
      expect(r.ok, r.reason).toBe(true)
      if (want) expect(bars.map((b, i) => (same(r.plots[0][i], want(b, i)) ? null : `bar ${i}: ${r.plots[0][i]} for ${want(b, i)}`)).filter(Boolean)).toEqual([])
    }
    expect(compare(src).wrong).toEqual([])
  })
})

describe('scripts written from the wider grammar', () => {
  it.each([528, 1072, 1887, 1908, 2166, 3370])('script %i', (seed) => { expect(compare(wideScriptOf(seed)).wrong, wideScriptOf(seed)).toEqual([]) }, 60000)

  // Left as it is: yesterday's value of a true/false `var` that never changes is that value on the first bar too (script 4056: `if b[1]` opens there, one
  // day early).
  const from = Number(process.env.TWO_ENGINES_FROM || 4220)
  const count = Number(process.env.TWO_ENGINES_COUNT || 120)
  it(`…and ${count} more from ${from}`, () => {
    const wrong = {}
    let compared = 0
    for (let i = from; i < from + count; i += 1) {
      const r = compare(wideScriptOf(i))
      compared += r.compared
      if (r.wrong.length) wrong[i] = r.wrong
    }
    expect(wrong).toEqual({})
    // ⛔ and it did compare: a grammar the page stops drawing would find nothing wrong with anything
    expect(compared).toBeGreaterThan(count)
  }, 600000)
})
