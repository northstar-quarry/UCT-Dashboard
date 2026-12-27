// app/src/components/chart/builder/memberPane/runFills.test.js
//
// ⭐⭐ (engine 129) THE MEMBER DOOR AND WHAT THE BAR-BY-BAR RUN COMPUTES: `fill()` bands, bar colours a setting switches on,
// and shapes whose colour changes per bar; and, on the formula lane, two bands that share a plot. Graded against
// TradingView's captures in `engine/__tests__/vendorHarness/vendorHarness.runFills.test.js`.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { memberPaneDefinition } from './memberPaneDefinition'
import { runFillColour } from './runFills'
import * as registry from '../../engine/nativeRegistry'
import { bandColoursFor, paintColoursFor } from '../../engine/binder'
import { bindingKey } from '../../engine/pool'
import { runtimeColumnsFor } from '../../engine/runtime/runtimeColumns'

const ID = 'u_member-pane-run-fills'
beforeEach(() => {
  vi.stubEnv('VITE_PINE_RUNTIME_PANE_ENABLED', '1')
  registry.registerRuntimeLane(runtimeColumnsFor)
})
afterEach(() => { registry.registerRuntimeLane(null); registry.uninstallUserDefinition(ID); vi.unstubAllEnvs() })

const BARS = Array.from({ length: 60 }, (_, i) => {
  const c = 100 + 10 * Math.sin(i / 4)
  return { t: new Date(Date.UTC(2024, 0, 1 + i)).toISOString().slice(0, 10), o: c - 1, h: c + 2, l: c - 2, c, v: 1000 }
})
// a running `var` total keeps a script off the formula lane
const V = (n) => `//@version=${n}\n${n >= 5 ? 'indicator' : 'study'}("run fills", overlay = true)\nvar float acc = 0.0\nacc := acc + close\n`
const door = (body, version = 5) => {
  const built = memberPaneDefinition({ source: V(version) + body, id: ID, name: 'x' })
  expect(built.ok, built.reason).toBe(true)
  expect(built.lane).toBe('runtime')
  return built
}
const compute = (built, inputs) => {
  const { installed, errors } = registry.installUserDefinitions([built.definition])
  expect(installed.length, errors.join(' | ')).toBe(1)
  const cols = registry.computeFor(installed[0], BARS, inputs, { tf: 'D', symbol: { ticker: 'SPY', exchange: 'NYSE Arca' }, newestBarIsForming: false, historyFromListing: true })
  expect(registry.columnErrors(cols) || {}).toEqual({})
  return { def: installed[0], cols, map: new Map(Object.keys(cols).map((k) => [bindingKey('i', k), cols[k]])) }
}
const bands = (built) => built.definition.plots.filter((p) => p.fill)
const note = (built, name) => (built.notes.find((n) => n.name === name) || {}).note
const PQ = 'p = plot(acc, "P")\nq = plot(acc + 1, "Q")\n'

describe('a band of a script drawn bar by bar', () => {
  it('one written colour is the static band: its exact transparency, and the version\'s own default', () => {
    for (const [body, version, colour, opacity] of [
      ['fill(p, q, color = color.new(color.red, 90))', 6, '#F23645', 0.1],
      ['fill(p, q, color.red)', 5, '#FF5252', 1],
      ['fill(p, q, color.red)', 4, '#FF5252', 0.1],          // set F: v4 with no `transp` is 90
      ['fill(p, q, color.red, 60)', 4, '#FF5252', 0.4],      // v4's fourth argument is `transp`
      ['fill(p, q, color = color.red, transp = 0)', 4, '#FF5252', 1],
    ]) {
      const b = bands(door(`${PQ}${body}\n`, version))
      expect(b.length, body).toBe(1)
      expect([b[0].fillColor, b[0].fillOpacity], body).toEqual([colour, opacity])
      expect(b[0].fill, body).toEqual({ with: 'out2' })
    }
  })

  it('a colour that changes per bar is the run\'s own, and `na` paints nothing', () => {
    const built = door(`${PQ}fill(p, q, color = close > open + 1.5 ? color.new(color.red, 50) : close > 100 ? color.lime : na)\nplot(open, "O")\n`)
    const { def, cols, map } = compute(built)
    const [b] = def.plots.filter((x) => x.fill)
    const paint = bandColoursFor(b, 'i', map, BARS.length)
    BARS.forEach((bar, i) => expect(paint[i], `bar ${i}`).toBe(bar.c > 100 ? '#00E676' : null))
    expect(cols[b.key][3]).toBeCloseTo(BARS.slice(0, 4).reduce((a, x) => a + x.c, 0), 6)
    expect(note(built, 'Not drawn by this pane')).toBeUndefined()
  })

  it('v4 per bar with no `transp` is 90 over opaque colours; a colour with its own alpha keeps it (hist-check-958)', () => {
    const [b] = bands(door(`${PQ}fill(p, q, color = close > open ? color.red : color.lime)\n`, 4))
    expect(b.fill.colorPacked).toEqual({ transparency: 90 })
    const own = door(`${PQ}fill(p, q, color = bar_index % 2 == 0 ? color.new(color.red, 20) : color.lime)\n`, 4)
    const [k] = bands(own)
    expect(k.fill.colorPacked).toEqual({})
    const { def, map } = compute(own)
    const seen = bandColoursFor(def.plots.find((x) => x.fill), 'i', map, BARS.length)
    const at = (even) => seen[even ? 6 : 7]
    expect([at(true), at(false)]).toEqual(['#FF5252CC', '#00E67619'])   // (90 as the run packs it: one step of 255 from a style's own rounding)
  })

  it('a colour a setting chooses follows the setting', () => {
    const built = door(`c = input.color(color.red, "Band")\n${PQ}fill(p, q, color = c)\n`)
    expect(built.definition.inputs.map((x) => x.key)).toContain('c')
    const { def, map } = compute(built, { c: '#112233' })
    expect(bandColoursFor(def.plots.find((x) => x.fill), 'i', map, BARS.length)[5]).toBe('#112233')
  })

  it('hidden plots and levels are edges (TradingView draws a band between two hidden plots)', () => {
    const built = door('p = plot(acc, display = display.none)\nq = plot(acc + 1, display = display.none)\nfill(p, q, color.red)\nplot(acc + 2, "seen")\n'
      + 'h = hline(70)\nl = hline(30)\nfill(h, l, color.new(color.blue, 80))\n')
    const { def, cols } = compute(built)
    const b = def.plots.filter((x) => x.fill)
    expect(b.length).toBe(2)
    expect(b.every((x) => x.hidden === true)).toBe(true)
    expect(Array.from(cols[b[0].key]).slice(0, 3).map((v, i) => cols[b[0].fill.with][i] - v)).toEqual([1, 1, 1])
    expect([cols[b[1].key][9], cols[b[1].fill.with][9]]).toEqual([70, 30])
  })

  it('bands that share a plot are all drawn', () => {
    const built = door(`${PQ}r = plot(acc - 1, "R")\nfill(p, q, color.red)\nfill(p, r, color.lime)\nfill(q, r, color.blue)\nfill(p, q, color.white)\n`)
    const { def, cols } = compute(built)
    const got = def.plots.filter((x) => x.fill).map((x) => [Math.abs(cols[x.key][4] - cols[x.fill.with][4]), x.fillColor])
    expect(got.sort((a, b) => (a[1] < b[1] ? -1 : 1))).toEqual([[2, '#2962FF'], [1, '#00E676'], [1, '#FF5252'], [1, '#FFFFFF']].sort((a, b) => (a[1] < b[1] ? -1 : 1)))
  })

  it('`display`: none draws nothing and says nothing, a setting decides, and what moves the band is named', () => {
    const none = door(`${PQ}fill(p, q, color.red, display = display.none)\n`)
    expect([bands(none).length, none.notes.filter((n) => /fill/.test(n.name + n.note)).length]).toEqual([0, 0])
    const by = door(`s = input.bool(false, "Show")\n${PQ}fill(p, q, color.red, display = s ? display.all : display.none)\n`)
    expect(bands(by)[0].fill.hiddenWhen).toBeTruthy()
    const last = door(`${PQ}fill(p, q, color.red, show_last = 5)\n`)
    expect(bands(last).length).toBe(0)
    expect(note(last, '`fill` (line 7)')).toMatch(/`show_last`/)
    const apart = door('p = plot(acc, offset = -3)\nq = plot(acc + 1)\nfill(p, q, color.red)\n')
    // (engine 152) two plots moved by different amounts: the band is drawn, each edge where its own plot is (`hist-check-472`)
    expect(bands(apart).length).toBe(1)
    expect(note(apart, '`fill` (line 7)')).toBeUndefined()
  })

  it('a gradient is drawn (`gradientBands.test.js`)', () => {
    const built = door(`${PQ}fill(p, q, 100, 0, top_color = color.red, bottom_color = color.lime)\n`)
    expect(bands(built).map((b) => b.fill.gradient)).toEqual([{ topValue: 100, bottomValue: 0, topColor: '#FF5252', bottomColor: '#00E676' }])
  })

  it('no key an older document names moves: the bands\' own columns come last', () => {
    const body = `${PQ}alertcondition(close > open, "Up")\n`
    const before = door(body).definition.plots.find((p) => p.label === 'Up').key
    const after = door(`${body}fill(p, q, color = close > open ? color.red : color.lime)\n`).definition.plots
    expect(after.find((p) => p.label === 'Up').key).toBe(before)
  })
})

describe('runFillColour', () => {
  it('refuses a `transp` it cannot read, and two transparencies at once over one colour', () => {
    expect(runFillColour({ transp: 'unread' }, 5).why).toMatch(/not a number/)
    expect(runFillColour({ transp: 50, fixedColour: { hex: '#FF0000', t: 20 }, colourOpaque: false }, 4).why).toMatch(/may carry its own/)
  })
})

describe('a bar colour a setting switches on', () => {
  const BODY = 'on = input.bool(false, "Color bars?")\nplot(acc, "P")\nbarcolor(on ? (close > open ? color.lime : color.red) : na)\n'
  it('is carried: nothing while the switch is off, the script\'s colours once it is on', () => {
    const built = door(BODY)
    expect(note(built, 'Not drawn by this pane')).toBeUndefined()
    const off = compute(built)
    expect(paintColoursFor(off.def.paints[0], 'i', off.map, BARS.length).every((c) => c === null)).toBe(true)
    const on = compute(built, { on: true })
    expect(paintColoursFor(on.def.paints[0], 'i', on.map, BARS.length)[7]).toBe('#00E676')
  })
})

describe('a shape whose colour changes per bar', () => {
  it('is drawn with the run\'s colour column', () => {
    const built = door('plotshape(acc > 0, "S", shape.circle, location.abovebar, color = acc > 1000 ? color.red : color.lime)\n')
    const s = built.definition.plots.find((p) => p.label === 'S')
    expect(s.colorPacked).toEqual({})
    const { cols } = compute(built)
    expect(cols[s.colorMode.slice(7)][0]).not.toBe(cols[s.colorMode.slice(7)][40])
    expect(built.withheld).toEqual([])
  })
})

describe('the formula lane: two bands of one plot', () => {
  const host = (body) => {
    const built = memberPaneDefinition({ source: `//@version=5\nindicator("bands", overlay = true)\n${body}`, id: ID, name: 'x' })
    expect(built.ok, built.reason).toBe(true)
    expect(built.lane).not.toBe('runtime')
    return compute(built)
  }
  it('every band is drawn, each between its own two plots', () => {
    const { def, cols } = host('m = plot(close, "M")\nu = plot(close + 5, "U")\nd = plot(close - 7, "D")\n'
      + 'fill(m, u, color.new(color.red, 80))\nfill(m, d, color.new(color.lime, 80))\nfill(u, d, color.new(color.blue, 80))\nfill(m, u, color.new(color.white, 80))\n')
    const got = def.plots.filter((p) => p.fill).map((p) => [Math.round(Math.abs(cols[p.key][9] - cols[p.fill.with][9])), p.fillColor]).sort()
    expect(got).toEqual([[12, '#2962FF'], [5, '#FF5252'], [5, '#FFFFFF'], [7, '#00E676']])
  })
})

describe('engine 147 — a band whose `transp =` is a setting', () => {
  it('is drawn at the member\'s value, not the author\'s default', () => {
    const built = door(`tp = input(40, title = "Fade")\n${PQ}fill(p, q, color = close > open ? color.lime : color.red, transp = tp)\n`, 4)
    expect(note(built, '`fill` (line 8)')).toBeUndefined()
    const paintAt = (inputs) => {
      const { def, map } = compute(built, inputs)
      return bandColoursFor(def.plots.find((x) => x.fill), 'i', map, BARS.length)[5]
    }
    expect(paintAt()).toBe('#00E67699')
    expect(paintAt({ tp: 80 })).toBe('#00E67633')
  })
})
