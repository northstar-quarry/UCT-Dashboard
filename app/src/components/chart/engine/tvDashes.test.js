// app/src/components/chart/engine/tvDashes.test.js — engine 152
//
// ⭐⭐ THE DASHES TRADINGVIEW DRAWS (`hist-check-499`, `-500`: run lengths read off its own pixels at widths 1 to 4), and the looks an old
// script writes by a bare word (`hist-check-489` to `-498`).
import { describe, it, expect, vi, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { translatePine } from './ast/pine.js'
import { memberPaneDefinition } from '../builder/memberPane/memberPaneDefinition'
import { __forceRuntimeLaneForTests } from '../builder/memberPane/memberPaneDefinition'
import { drawingDash, isPineDocument, tvLineStyle } from './tvDashes.js'
import { paintObjects } from './objectCanvas'
import { patchLightweightCharts } from '../../../../scripts/chartLibraryPatch.mjs'

afterEach(() => vi.unstubAllEnvs())
const LIB = readFileSync(path.join(process.cwd(), 'node_modules/lightweight-charts/dist/lightweight-charts.production.mjs'), 'utf8')
/** The library's own dash table, cut out of a build and run. */
const dashTable = (code) => {
  const at = code.indexOf('function(t,i){switch(t){case 0:default:return[];case 1:return[i,i]')
  const src = code.slice(at, code.indexOf('}}', at) + 2)
  return new Function(`return (${src})`)()
}
const presentation = (src) => translatePine(src, { strict: true }).outputs[0].presentation

describe('dashes', () => {
  it('a level and a plot: dashes of 5 widths 6 apart, dots of 1 width 3 apart', () => {
    const dash = dashTable(patchLightweightCharts(LIB))
    for (const w of [1, 2, 3, 4]) {
      expect(dash(tvLineStyle(2), w)).toEqual([5 * w, 6 * w])
      expect(dash(tvLineStyle(1), w)).toEqual([w, 3 * w])
    }
    // the library's own five are what they were, and the shipped build draws a style it does not know as a solid line
    const shipped = dashTable(LIB)
    for (const s of [0, 1, 2, 3, 4]) expect(dash(s, 2)).toEqual(shipped(s, 2))
    expect([shipped(5, 2), shipped(6, 2)]).toEqual([[], []])
    expect([0, 3, 4].map(tvLineStyle)).toEqual([0, 3, 4])
  })
  it('only a Pine document asks for them', () => {
    expect([isPineDocument({ meta: { pineVersion: null } }), isPineDocument({ meta: { pineVersion: 6 } }), isPineDocument({ meta: {} }), isPineDocument(null)])
      .toEqual([true, true, false, false])
  })
  it('a drawing: dashes 5 on 6 off, dots 1 on 2 off, at its own width; any that is not a Pine script\'s keeps its own', () => {
    expect([1, 2, 4].map((w) => drawingDash('dashed', w))).toEqual([[5, 6], [10, 12], [20, 24]])
    expect([1, 2, 4].map((w) => drawingDash('dotted', w))).toEqual([[1, 2], [2, 4], [4, 8]])
    expect([drawingDash('solid', 3), drawingDash('arrow_right', 3), drawingDash(undefined, 3)]).toEqual([[], [], []])
    const dashes = (extra) => {
      const got = []
      const ctx = new Proxy({}, { get: (_t, k) => (k === 'setLineDash' ? (d) => { if (d.length) got.push(d) } : k === 'measureText' ? () => ({ width: 1 }) : () => {}), set: () => true })
      const line = { x1: 1, y1: 1, x2: 5, y2: 1, color: '#000000', width: 3, style: 'dashed', extend: 'none' }
      paintObjects(ctx, { lines: [line], labels: [], boxes: [], tables: [], ...extra },
        { timeToX: (b) => b * 10, barToX: (b) => b * 10, priceToY: (p) => p * 10, width: 200, height: 100 })
      return got
    }
    const own = dashes({ pine: true })
    if (own.length) { expect(own[0]).toEqual([15, 18]); expect(dashes({ ported: true })[0]).toEqual([6, 4]); expect(dashes({})[0]).toEqual([6, 4]) }
    else throw new Error('the line was not painted, so nothing was checked')
  })
})

describe('the looks an old script writes by a bare word', () => {
  const v = (n, body) => `${n ? `//@version=${n}\n` : ''}study("s")\n${body}\n`
  it('mean what `plot.style_…` means, in v1 to v3', () => {
    for (const n of [0, 2, 3]) {
      for (const st of ['line', 'linebr', 'histogram', 'columns', 'area', 'areabr', 'circles', 'cross', ...(n === 3 ? ['stepline'] : [])]) {
        const old = presentation(v(n, `plot(close, style=${st}, linewidth=3)`))
        const now = presentation(v(4, `plot(close, style=plot.style_${st}, linewidth=3)`))
        const look = (p) => [p.style, p.bars, p.fillTo, p.dot, p.stepAt, p.sparse, p.width, p.styleUncarried, p.looksUnread]
        expect(look(old), `v${n} ${st}`).toEqual(look(now))
      }
    }
    expect(presentation(v(3, 'plot(close, style=histogram)')).bars).toBe('width')
  })
  it("a script's own variable of that name is its variable", () => {
    const p = presentation(v(3, 'histogram = close + 2\nplot(close, style=histogram)'))
    expect(p.style).not.toBe('histogram')
  })
  it('an unstyled level of v1 and v2 is the grey dashed line of later versions', () => {
    for (const n of [0, 2]) {
      const d = memberPaneDefinition({ source: v(n, 'hline(5)\nhline(6, linestyle=dotted, linewidth=2)\nplot(close)'), id: 'u_old', name: 's' })
      expect(d.definition.plots.filter((p) => p.style === 'hlines').map((p) => [p.color, p.lineStyle, p.width]), `v${n}`)
        .toEqual([['#808080', 'dashed', 1], ['#808080', 'dotted', 2]])
    }
  })
})

describe('a line of a function that carries on the line above it', () => {
  const formula = (src) => translatePine(src, { strict: true }).outputs[0].formula
  const F = (body, call) => `//@version=6\nindicator("s")\n${body}\nplot(${call})\n`
  it('begins with `:` at the body\'s own indent, or to its left', () => {
    const want = formula(F('s(m) => m > 5 ? 1 : m > 3 ? 2 : 3', 's(close)'))
    expect(formula(F('s(m) =>\n      m > 5 ? 1\n     : m > 3 ? 2\n     : 3', 's(close)'))).toBe(want)
    expect(formula(F('s(m) =>\n     m > 5 ? 1\n     : m > 3 ? 2\n     : 3', 's(close)'))).toBe(want)
  })
  it('begins with a sign at an indent no block can have; a sign at a block\'s indent begins a statement', () => {
    expect(formula(F('p(m, r) =>\n     m\n     + r', 'p(close, open)'))).toBe(formula(F('p(m, r) => m + r', 'p(close, open)')))
    expect(formula(F('q(m) =>\n    x = m * 2\n    x\n     - 0.25', 'q(close)'))).toBe(formula(F('q(m) => m * 2 - 0.25', 'q(close)')))
    expect(formula(F('q(m) =>\n    x = m * 2\n    -x', 'q(close)'))).toBe(formula(F('q(m) => -(m * 2)', 'q(close)')))
  })
  it('a colour helper wrapped so keeps every colour', () => {
    const p = presentation('//@version=2\nstudy("s")\na = sma(close, 5)\nf(x, r) =>\n      change(x)>=0 and close>r ? lime\n     :change(x)<0 and close>r ? maroon\n     :gray\nplot(a, color=f(a, open))\n')
    expect(p.colorPalette).toEqual(['#00FF00', '#800000', '#808080'])
  })
})

describe('a band between two levels of a script run bar by bar', () => {
  it('fills the pane when it has one colour, and stops at the newest bar when it has many', () => {
    vi.stubEnv('VITE_PINE_RUNTIME_PANE_ENABLED', '1')
    __forceRuntimeLaneForTests(true)
    try {
      const d = memberPaneDefinition({ source: '//@version=6\nindicator("s")\nvar x = 0.0\nx := nz(x[1]) + (close > open ? 1 : -1)\nplot(x)\na = hline(1)\nb = hline(2)\nc = hline(3)\nfill(a, b, color.red)\nfill(b, c, x > 0 ? color.red : color.green)\n', id: 'u_member-pane-band', name: 's' })
      expect(d.ok, d.reason).toBe(true)
      const fills = d.definition.plots.filter((p) => p.fill).map((p) => [!!p.fill.colorMode, p.fill.across === true])
      expect(fills.sort()).toEqual([[false, true], [true, false]])
    } finally { __forceRuntimeLaneForTests(false) }
  })
})
