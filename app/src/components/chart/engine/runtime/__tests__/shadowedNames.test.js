// ⭐⭐ (engine 157) A LINE THAT DECLARES ITS OWN `g` AND READS THE SCRIPT'S (`ast/pineShadows.js`), as TradingView draws it: `hist-check-682` in version 5
// and `-683` in version 6, every plot on all 694 days, by the page and by the run. Before: both engines counted bars where the script says yesterday's close.
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { toProductBars } from '../../__tests__/vendorHarness/ourSide.js'
import { lexPine } from '../../ast/pine.js'
import { ownNamesForShadows } from '../../ast/pineShadows.js'
import { paste, openDoor, closeDoor, walk } from './memberDoorRun.js'

beforeAll(openDoor)
afterAll(closeDoor)

const LOOP = 'zzq = array.new_float(0)\nfor zzi = 0 to bar_index % 3\n    array.push(zzq, zzi)\nplot(array.size(zzq))\n'
const missing = (x) => x == null || !Number.isFinite(x)
const same = (a, b) => (missing(a) ? missing(b) : !missing(b) && Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a)))

describe.each([682, 683])('hist-check-%i', (n) => {
  const cap = JSON.parse(readFileSync(path.resolve(process.cwd(), `../tests/fixtures/vendor/harness/hist-check-${n}-rddt-1d-2026-12-25.json`), 'utf8'))
  const own = toProductBars(cap)
  const lines = cap.source.text.split('\n')
  const symbol = { ticker: 'RDDT', exchange: 'NYSE', tickerid: 'NYSE:RDDT', securityType: 'Stock' }
  it.each([['page', ''], ['run', LOOP]])('by the %s, every plot on every day', (lane, extra) => {
    const wrong = []
    cap.study.plots.forEach(({ title }, k) => {
      const p = paste(`${lines.filter((l) => !/^plot\(/.test(l) || l.includes(`"${title}"`)).join('\n')}\n${extra}`, { bars: own, symbol })
      if (!p.ok) { wrong.push(`${title}: ${p.reason}`); return }
      const at = cap.plotValues.rows.findIndex((r, i) => !same(r[k + 1], p.plots[0][i]))
      if (at >= 0) wrong.push(`${title} day ${at}: TradingView ${cap.plotValues.rows[at][k + 1]}, here ${p.plots[0][at]}`)
    })
    expect(cap.plotValues.rows.length).toBe(694)
    expect(wrong).toEqual([])
  }, 120000)
})

describe('which lines are given a name of their own', () => {
  const names = (src, version = 5) => lexPine(`//@version=${version}\nindicator("t")\n${src}\n`).tokens.filter((t) => t.kind === 'ident' && /__own\d+/.test(t.value)).map((t) => `${t.value}@${t.line - 2}`)
  it.each([
    ['a function', 'g = close\nf() =>\n    g = g[1] + 1\n    g := g + 1\n    g[2]\nplot(f() + g)', ['g__own2@3', 'g__own2@4', 'g__own2@4', 'g__own2@5']],
    ['a pair', 'g = close\nh = open\nif close > open\n    [g, h] = f(g[1], h)\n    u := g + h', ['g__own2@4', 'h__own2@4', 'g__own2@5', 'h__own2@5']],
    ['a field of it', 'b = bar.new()\nf() =>\n    bool b = b.h > b.l[1]\n    b', ['b__own2@3', 'b__own2@4']],
    ['a value that hangs from the line', 'g = close\nf() =>\n    g = if close > open\n        g[1]\n    else\n        0.0\n    g', ['g__own2@3', 'g__own2@7']],
    ['a block inside the block', 'g = close\nf() =>\n    g = g[1]\n    if g > 1\n        g = g + 1\n        u := g\n    g', ['g__own2@3', 'g__own2@4', 'g__own2__own2@5', 'g__own2@5', 'g__own2__own2@6', 'g__own2@7']],
    ['a name it only hands on as an argument’s', 'g = close\nf() =>\n    g = nz(g[1])\n    k(g = g, x = 1)', ['g__own2@3', 'g__own2@4']],
  ])('%s', (_what, src, want) => { expect(names(src)).toEqual(want) })
  it.each([
    ['a line that does not read it', 'g = close\nf() =>\n    g = open\n    g[1]'],
    ['a line written again and not declared', 'var g = 0.0\nif close > open\n    g := g[1] + 1'],
    ['a parameter', 'x = close\nf(x) =>\n    x = nz(x[1]) + 1\n    x'],
    ['a name declared after the function', 'f() =>\n    g = nz(g[1]) + 1\n    g\ng = close'],
    ['a function of that name', 'g(x) => x\nf() =>\n    g = g(close)\n    g'],
    ['two in one block', 'f() =>\n    g = close\n    g = g[1]\n    g'],
    ['a loop’s own name', 'i = 5\nfor i = 0 to 3\n    i = i + 1'],
    ['a named argument', 'g = close\nf() =>\n    g = k(g = 1)\n    g'],
  ])('⛔ not %s', (_what, src) => { expect(names(src)).toEqual([]) })
  it('⛔ not before version 5, and the same tokens where there is nothing to do', () => {
    const src = 'g = close\nf() =>\n    g = g[1] + 1\n    g'
    expect(names(src, 4)).toEqual([])
    const plain = lexPine('//@version=5\nindicator("t")\nplot(close)\n').tokens
    expect(ownNamesForShadows(plain, 5)).toBe(plain)
  })
  it('and the script’s own variable is untouched outside', () => {
    const p = paste('//@version=5\nindicator("t")\ng = close\nf() =>\n    g = g[1] + 1\n    g\nplot(g)\nplot(f())\n', { bars: walk(11, 20) })
    expect(p.plots[1].slice(1)).toEqual(p.plots[0].slice(0, -1).map((v) => v + 1))
  })
})
