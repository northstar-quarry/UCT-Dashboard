// Fix round 1, review Critical 1: a chart CANVAS cannot paint `var(--…)`. Canvas 2D ignores an unparseable
// strokeStyle and strokes in whatever the context last held, so the trade-plan canvas drew its stop and target in an
// arbitrary colour (it read LEVEL_ROLES' CSS values). This rail calls EVERY builder that hands a colour to a chart --
// price lines and drawing annotations -- and fails if any value is a CSS function rather than a real colour.
// `var()` stays only where CSS reads it (the level chips' `--level-color`).
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { colorPlanAnnotations, DARK_PAIR, onChart, planLineColor, PLAN_ROLE_FALLBACK, MUTED_FALLBACK } from './planColors'
import { contrastRatio } from '../../../lib/theme'
import { replayPriceLines } from '../components/notebook/ChartPlanPanel'
import { levelAnnotations, LEVEL_ROLES } from './tradeCanvas'
import { planPriceLines as boardLines } from '../components/notebook/BoardCard'
import { planPriceLines as tradeLines } from '../components/trade/TradeBeforeAfter'

const isPaintable = (c) => typeof c === 'string' && /^(#[0-9a-fA-F]{3,8}|rgba?\(|hsla?\()/.test(c.trim())
const ROLES = ['entry', 'stop', 'target', 'custom']

describe('every colour handed to a chart is a colour a canvas can paint', () => {
  it('the trade-plan canvas levels (all four roles)', () => {
    const levels = ROLES.map((role, i) => ({ id: `l${i}`, role, price: 100 + i }))
    const anns = levelAnnotations(levels)
    expect(anns).toHaveLength(4)
    for (const a of anns) expect(a.color, `${a.id}: ${a.color}`).toSatisfy(isPaintable)
    // and gain stays green, loss stays red
    expect(anns[1].color).toBe(PLAN_ROLE_FALLBACK.stop)
    expect(anns[2].color).toBe(PLAN_ROLE_FALLBACK.target)
  })

  it('the Setups board and the trade page price lines', () => {
    const plan = { entry: 10, stop: 9, target: 12 }
    for (const l of [...boardLines(plan), ...tradeLines(plan)]) expect(l.color).toSatisfy(isPaintable)
  })

  // Fix round 2 (re-review N5): the plan panel's replay price lines join the rail.
  it('the plan panel replay price lines', () => {
    const lines = replayPriceLines({ entry: 10, stop: 9, target: 12 })
    expect(lines).toHaveLength(3)
    for (const l of lines) expect(l.color).toSatisfy(isPaintable)
    expect(lines.find((l) => l.title === 'stop').color).toBe(PLAN_ROLE_FALLBACK.stop)
  })

  // N5: the muted fallback IS tokens.css :root --text-muted (read, never restated twice).
  it('MUTED_FALLBACK is the :root value of --text-muted', () => {
    const tokens = readFileSync(join(process.cwd(), 'src', 'styles', 'tokens.css'), 'utf8')
    const at = tokens.search(/^:root\s*\{/m)
    const root = tokens.slice(at, tokens.indexOf('}', at))
    const m = root.match(/--text-muted:\s*(#[0-9a-fA-F]{6})/)
    expect(m).toBeTruthy()
    expect(MUTED_FALLBACK.toLowerCase()).toBe(m[1].toLowerCase())
  })

  // A dark chart on a light page takes the dark themes' own colours, so these are tokens.css, never a second opinion.
  it('DARK_PAIR is what tokens.css gives the dark themes, for each pair a member can pick', () => {
    const tokens = readFileSync(join(globalThis.process.cwd(), 'src', 'styles', 'tokens.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    const block = (at) => tokens.slice(at, tokens.indexOf('}', at))
    const value = (css, name) => css.match(new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6})`))?.[1].toLowerCase()
    const root = block(tokens.search(/^:root\s*\{/m))
    expect([value(root, '--gain'), value(root, '--loss')]).toEqual(DARK_PAIR['green-red'])
    const pair = block(tokens.search(/^:root\[data-updown=["']blue-orange["']\]\s*\{/m))
    expect([value(pair, '--gain'), value(pair, '--loss')]).toEqual(DARK_PAIR['blue-orange'])
    expect(DARK_PAIR['red-green']).toEqual([...DARK_PAIR['green-red']].reverse())
  })

  it('a colour for a chart is seen on that chart, whatever page it is on', () => {
    for (const canvas of ['#17181a', '#000000', '#ffffff', '#f7f1e3', '#0b1f3a']) {
      for (const token of ['--gain', '--loss', '--ut-gold', '--text-muted']) {
        expect(contrastRatio(onChart(token, canvas), canvas), `${token} on ${canvas}`).toBeGreaterThanOrEqual(3)
      }
    }
  })

  it('the chart embed role lines, and the line colour for a role with no plan colour', () => {
    for (const a of colorPlanAnnotations([{ id: 'a', role: 'entry' }, { id: 'b', role: 'stop' }])) expect(a.color).toSatisfy(isPaintable)
    for (const r of ROLES) expect(planLineColor(r)).toSatisfy(isPaintable)
  })

  it('CONTROL: the CSS values the chips read ARE var() -- the predicate would catch them on a chart', () => {
    for (const r of LEVEL_ROLES) expect(r.color).not.toSatisfy(isPaintable)
  })
})
