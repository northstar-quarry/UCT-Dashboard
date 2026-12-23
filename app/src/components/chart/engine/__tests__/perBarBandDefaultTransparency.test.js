// app/src/components/chart/engine/__tests__/perBarBandDefaultTransparency.test.js
//
// ⭐⭐ ENGINE 129 — A v1-v4 `fill` WITH NO `transp` IS 90% TRANSPARENT WHEN ITS COLOUR CHANGES PER BAR, TOO.
// ⚰️ Only a static colour took TradingView's default, so a band coloured by a condition drew SOLID over the candles
// (`pmax-explorer`, `supertrend-explorer`, `cumulative-volume-delta`). The evidence is TradingView's own style state.
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { translatePine } from '../ast/pine'

const HARNESS = path.resolve(process.cwd(), '..', 'tests/fixtures/vendor/harness')
const script = (version, fill) => `//@version=${version}\n${version >= 5 ? 'indicator' : 'study'}("t", overlay=true)\n`
  + `a = plot(close)\nb = plot(open)\nup = close > open\n${fill}\n`
const bandOf = (src) => translatePine(src).presentation.fills[0]
const two = 'fill(a, b, color = up ? color.green : color.red)'

describe('a per-bar band and the transparency TradingView gives it', () => {
  it('THE EVIDENCE: a v4 band over a per-bar palette of opaque colours, no `transp`, is at 90 on TradingView', () => {
    for (const f of ['supertrend-strategy-deep-aapl-1d-2026-11-19.json', 'supertrend-strategy-deep-spy-1d-2026-11-19.json']) {
      const { study } = JSON.parse(fs.readFileSync(path.join(HARNESS, f), 'utf8'))
      for (const area of study.filledAreas) {
        expect(study.filledAreaState[area.id].transparency, f).toBe(90)
        const drawn = Object.values(study.palettes[area.palette].colors).map((c) => c.color)
        expect(drawn.every((c) => /^#[0-9A-F]{6}$/i.test(c)), `${f} ${area.palette}: opaque colours`).toBe(true)
      }
    }
  })
  it('v4 and older take 90: two colours, a colour or nothing, and a chain of three', () => {
    for (const v of [2, 3, 4]) expect(bandOf(script(v, v < 4 ? 'fill(a, b, color = up ? green : red)' : two)).opacity, `v${v}`).toBe(0.1)
    expect(bandOf(script(4, 'fill(a, b, color = up ? color.green : na)')).opacity).toBe(0.1)
    const chain = bandOf(script(4, 'fill(a, b, color = up ? color.green : close < open ? color.red : color.yellow)'))
    expect(chain.opacity).toBe(0.1)
    expect(chain.colorPalette.length).toBe(3)
  })
  it('v5 and v6 stay solid, and what the script writes wins', () => {
    for (const v of [5, 6]) expect(bandOf(script(v, two)).opacity ?? 1, `v${v}`).toBe(1)
    expect(bandOf(script(4, 'fill(a, b, color = up ? color.green : color.red, transp = 0)')).opacity).toBe(1)
    expect(bandOf(script(4, 'fill(a, b, color = up ? color.green : color.red, transp = 60)')).opacity).toBe(0.4)
    expect(bandOf(script(4, 'fill(a, b, color = up ? color.new(color.green, 40) : color.new(color.red, 40))')).opacity).toBeCloseTo(0.6, 12)
  })
  it('a colour that carries its own transparency keeps it beside one that does not', () => {
    const b = bandOf(script(4, 'fill(a, b, color = up ? #4CAF5080 : #FF5252)'))
    const colours = [b.colorUp, b.colorDown, ...(b.colorPalette || [])].filter(Boolean).map((c) => c.toUpperCase())
    expect(colours).toContain('#4CAF5080')
    expect(colours).toContain('#FF52521A')
    expect(b.opacity).toBeUndefined()
  })
})
