// What is written on a chart (a load that failed, a symbol without bars, the bar-close timer, a note on its history) lies on the
// member's own canvas, and that need not be of the page's kind: a dark chart in a light app, a white one on a dark page. It took the
// page's inks, so there it stood dark on dark (2.2:1 to 2.8:1) or white on white. Here each of them wears an ink the chart worked
// out for its canvas (utils/dividerColor.js), and that ink reads on it.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { panelFor, commandBarFor, parseColor } from '../../../utils/dividerColor'
import { oklchLightness } from '../legendInk'

const SRC = join(globalThis.process.cwd(), 'src')
const sheet = (f) => readFileSync(join(SRC, f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
const STOCK = sheet('components/StockChart.module.css'), BAR = sheet('components/chart/ChartToolbar.module.css')
const TIMER = sheet('components/chart/CountdownTimer.module.css'), WAIT = sheet('components/chart/ChartSkeleton.module.css')
const TOKENS = readFileSync(join(SRC, 'styles/tokens.css'), 'utf8') + readFileSync(join(SRC, 'styles/signature.css'), 'utf8')
/** The last `prop` of the rule(s) of exactly this selector. */
const says = (css, sel, prop) => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].filter(([, s]) => s.trim() === sel)
  .flatMap(([, , d]) => [...d.matchAll(new RegExp(`(?:^|;)\\s*${prop}:\\s*([^;]+)`, 'g'))].map((m) => m[1].trim())).at(-1)

const lin = (v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)
const lum = (c) => 0.2126 * lin(c[0]) + 0.7152 * lin(c[1]) + 0.0722 * lin(c[2])
const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05) }
const mix = (a, b, share) => a.map((v, i) => v * share + b[i] * (1 - share))
const CANVASES = ['#17181a', '#000000', '#0b1020', '#212731', '#ffffff', '#f7f1e3', '#faf6f1', '#eef2f7']

describe('what is written on a chart wears the chart\'s own ink', () => {
  it('a sentence (no data, a load that failed, a note on its history)', () => {
    expect(says(STOCK, '.wrapper', '--chart-note-ink')).toBe('color-mix(in srgb, var(--chart-panel-text) 55%, var(--chart-panel-text-strong))')
    for (const sel of ['.error', '.historyNote']) expect([sel, says(STOCK, sel, 'color')]).toEqual([sel, 'var(--chart-note-ink, var(--text-muted))'])
    for (const c of CANVASES) { const p = panelFor(c); expect([c, ratio(mix(parseColor(p.text), parseColor(p.textStrong), 0.55), parseColor(c)) >= 4.5]).toEqual([c, true]) }
  })
  it('what stands beside it: the button and "Report this" are on the chart too', () => {
    const d = STOCK.match(/\.error > \* \{([^}]*)\}/)[1]
    for (const name of ['--text-muted', '--text-bright', '--bg-elevated', '--border']) expect(d).toMatch(new RegExp(`${name}: var\\(--chart-`))
  })
  it('the bar-close timer, beside the tools and over the chart', () => {
    expect(says(BAR, '.countdown', 'color')).toMatch(/^color-mix\(in srgb, var\(--chart-cmd-icon, .*\), var\(--chart-panel-text, /)
    expect(says(BAR, '.countdown', 'opacity')).toBeUndefined()
    expect([says(TIMER, '.value', 'color'), says(TIMER, '.label', 'color'), says(TIMER, '.countdown', 'background')])
      .toEqual(['var(--chart-cmd-icon-active, var(--ut-gold, #dcbb5e))', 'var(--chart-panel-text, var(--text-muted, #888))', 'var(--chart-panel-bg, rgba(0,0,0,0.6))'])
    for (const c of CANVASES) expect([c, ratio(mix(parseColor(commandBarFor(c).icon), parseColor(panelFor(c).text), 0.5), parseColor(c)) >= 4.5]).toEqual([c, true])
  })
  it('a note on the date the chart was sent to: the gold that reads on this canvas, on its own wash', () => {
    expect(says(STOCK, '.replayBadge', 'color')).toBe('var(--chart-cmd-icon-active, var(--ut-gold, #dcbb5e))')
    for (const c of CANVASES) expect([c, ratio(parseColor(commandBarFor(c).iconActive), mix([220, 187, 94], parseColor(c), 0.18)) >= 4.5]).toEqual([c, true])
  })
  it('the ground under a chart that is not drawn is its canvas, whole: at 88% white was grey', () => {
    for (const [css, sel] of [[STOCK, '.wrapper'], [WAIT, '.skeleton']]) {
      const own = css.match(new RegExp(`@supports \\(color: rgb\\(from white r g b\\)\\) \\{\\s*\\${sel} \\{ background: ([^;]+);`))?.[1]
      expect([sel, own]).toEqual([sel, 'rgb(from var(--chart-panel-bg, var(--widget-canvas, #17181a)) r g b / 1)'])
    }
  })
})

describe('up and down under the crosshair', () => {
  // [the band StockChart publishes, the page's up and down in each pair a member can pick, the canvas]
  const DARK = ['#34d17c', '#ed766b', '#df4646', '#ff8c1a', '#2faf68', '#2f9bff'], LIGHT = ['#0a5c22', '#b12f2f', '#a35100', '#1c7a45', '#1d5fc4']
  const CASES = [['dark page, dark chart', 0.946, 1, DARK, '#17181a', true], ['light page, light chart', 0.132, 0.192, LIGHT, '#ffffff', true],
    ['light page, dark chart', 0.852, 0.912, LIGHT, '#17181a', false], ['dark page, light chart', 0.216, 0.276, DARK, '#ffffff', false]]
  const [, a, b, , c, d] = STOCK.match(/oklch\(from var\(--loss\) clamp\(([\d.]+) \* var\(--legend-val-lmin, 0\) \+ ([\d.]+), (l), ([\d.]+) \* var\(--legend-val-lmax, 1\) \+ ([\d.]+)\) c h\)/).map(Number)
  /** `hex` at another OKLCH lightness, its hue and strength kept. */
  const atLightness = (hex, L) => {
    const [r, g, bl] = parseColor(hex).map(lin)
    const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * bl), m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * bl), s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * bl)
    const A = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, B = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s
    const [x, y, z] = [L + 0.3963377774 * A + 0.2158037573 * B, L - 0.1055613458 * A - 0.0638541728 * B, L - 0.0894841775 * A - 1.291485548 * B].map((v) => v ** 3)
    return [4.0767416621 * x - 3.3077115913 * y + 0.2309699292 * z, -1.2684380046 * x + 2.6097574011 * y - 0.3413193965 * z, -0.0041960863 * x - 0.7034186147 * y + 1.707614701 * z]
      .map((v) => { const u = Math.max(0, Math.min(1, v)); return 255 * (u <= 0.0031308 ? 12.92 * u : 1.055 * u ** (1 / 2.4) - 0.055) })
  }
  it('both figures keep to the same limits, and the colours named here are the app\'s', () => {
    expect(STOCK).toContain(`oklch(from var(--ut-green-bright) clamp(${a} * var(--legend-val-lmin, 0) + ${b}, l, ${c} * var(--legend-val-lmax, 1) + ${d}) c h)`)
    for (const hex of [...DARK, ...LIGHT]) expect([hex, TOKENS.includes(hex)]).toEqual([hex, true])
  })
  it.each(CASES)('%s: every one reads, and where the two are of one kind it stays as it is', (_, lmin, lmax, inks, canvas, same) => {
    for (const hex of inks) {
      const L = oklchLightness(hex), at = Math.max(a * lmin + b, Math.min(L, c * lmax + d))
      expect([hex, ratio(atLightness(hex, at), parseColor(canvas)) >= 4.5]).toEqual([hex, true])
      if (same) expect([hex, Math.abs(at - L) < (hex === '#df4646' ? 0.05 : 0.025)]).toEqual([hex, true])   // the app's plain red is 4.4:1 on a chart: a step up
    }
  })
  it('CONTROL: left as they are, some would not read on a canvas of the other kind', () => {
    expect(ratio(parseColor('#ed766b'), parseColor('#ffffff'))).toBeLessThan(3)
    expect(ratio(parseColor('#b12f2f'), parseColor('#17181a'))).toBeLessThan(3)
  })
})
