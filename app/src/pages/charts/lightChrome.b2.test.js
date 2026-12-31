// Decision B2 (2026-11-07): in the LIGHT app theme the chart canvas keeps its own theme, while
// the chrome around it follows the page: a /charts chart widget's drag bar, tab strip, identity
// row and TF bar, and the Chart Settings dialog. Both are pure CSS (the canvas colours are JS and
// untouched), and jsdom does no cascade, so this reads the stylesheets and does the cascade's
// arithmetic itself, in the style of ColumnPicker.va6.test.jsx and TickerPopup.chartHeaderInk.
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { allThemes, parseColor, resolveVars, signatureThemes } from '../terminal/a11y/__tests__/terminalContrast'
import { contrast, composite } from '../../styles/__tests__/contrastMath'
import { APP_THEMES } from '../../styles/appThemes'
import { CHART_THEMES } from '../../components/chart/chartThemes'
import { SITE_HEADER_INK, chartHeaderStyleVars, canvasEntry, lightHeadVars } from '../../components/chart/pane/headerChrome'

const SRC = join(globalThis.process.cwd(), 'src')
const read = (p) => readFileSync(join(SRC, p), 'utf8').replace(/\r\n/g, '\n')
const strip = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '')
const WS = strip(read('pages/charts/ChartsWorkspace.module.css'))
const CSM = strip(read('components/chart/ChartSettingsModal.module.css'))
const TOKENS = strip(read('styles/tokens.css'))

/** [selectorList[], body] for every flat rule. */
const rules = (css) => [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .map((m) => [m[1].split(',').map((s) => s.trim()), m[2]])
const decls = (body) => new Map([...body.matchAll(/(--[\w-]+|[a-z-]+)\s*:\s*([^;]+);/g)]
  .map((m) => [m[1], m[2].trim()]))
const ruleFor = (css, selector) => rules(css).filter(([sels]) => sels.includes(selector)).map(([, b]) => decls(b))

const LIGHT = ":global([data-theme='light'])"
const SCOPE = `${LIGHT} [data-charts-theme='default'] .widget`
// (2026-12-30) these rules are a light chart's, or one whose colour is not known: a dark chart keeps its own dark header
const CHART = `${SCOPE}:not([data-dark-chart])`
const DARK_BLOCK = ruleFor(WS, `${SCOPE}`)[0]
// (2026-11-29, #3260) the chart widget's drag bar is named by the class WidgetHost sets while its active tab is a mounted
// chart (`.widgetHasChart`, pinned in WidgetHost.noHas.test.jsx), no longer by `:has(.chartWidget)`: a `:has()` over the
// whole widget was re-searched on every restyle (styles/hasOverBoardSubtree.test.js). Same rule, same declarations.
const DRAG_BAR = `${CHART}.widgetHasChart > .widgetHeader`
const ROWS = [
  `${CHART} .chartWidget > .chartTabStrip`,
  `${CHART} .chartWidget > .chartHeaderTop`,
  `${CHART} .chartWidget > .tfBar`,
]
const LIFT = ruleFor(WS, ROWS[2])[0]
const ALIASES = ruleFor(WS, LIGHT)[0]

// the page's own ground, unless the chart is a light one: then the chart's own colour (headerChrome.js lightHeadVars)
const GROUND = 'var(--chart-light-canvas, var(--pg-bg-elevated))'
const ground = (v) => (v || '').replace(/var\(--chart-light-canvas, (var\(--[\w-]+\))\)/, '$1')

const LIGHT_THEMES = Object.entries(allThemes())
  .filter(([name]) => name === 'light' || APP_THEMES.some((t) => `uct:${t.id}` === name && t.family === 'light'))
  .map(([name, raw]) => [name, new Map(raw)])

const opaque = (value, vars, under) => {
  const c = parseColor(resolveVars(value.replace(/\s*!important$/, ''), vars))
  return c.alpha >= 1 ? c.rgb.map(Math.round) : composite(c.rgb, c.alpha, under)
}
/** `[theme what ratio]` for every ink under 4.5:1 on each named page surface. */
function failures(inks, surfaces) {
  const out = []
  for (const [name, vars] of LIGHT_THEMES) {
    for (const s of surfaces) {
      const bg = opaque(`var(${s})`, vars, [255, 255, 255])
      for (const [what, ink] of Object.entries(inks)) {
        const r = contrast(opaque(ink, vars, bg), bg)
        if (r < 4.5) out.push(`${name} ${what} on ${s} ${r.toFixed(2)}`)
      }
    }
  }
  return out
}

describe('B2: a /charts chart widget\'s chrome follows the light page', () => {
  it('CONTROL: the dark re-assertion and the lift both exist, and there are light themes to check', () => {
    expect(DARK_BLOCK?.get('--bg'), 'the dark widget block moved; re-derive this rail').toBe('#000000')
    expect(LIFT, 'the lift block is gone').toBeTruthy()
    expect(LIGHT_THEMES.length, 'no light theme found: the theme walk broke').toBeGreaterThan(1)
  })

  it('the three ChartPane rows share ONE lift rule (tab strip, identity row, TF bar)', () => {
    const lists = rules(WS).filter(([sels]) => ROWS.every((r) => sels.includes(r)))
    expect(lists, 'the three rows are not one selector list').toHaveLength(1)
  })

  it('the drag bar is lifted by a rule of its own, so a browser without :has() keeps the rows', () => {
    // one unparseable selector drops its WHOLE list; the floor (Chrome / Firefox 100) lacks :has()
    const withHas = rules(WS).filter(([sels]) => sels.some((s) => s.includes(':has(')) && sels.some((s) => ROWS.includes(s)))
    expect(withHas).toEqual([])
    const bar = rules(WS).filter(([sels]) => sels.length === 1 && sels[0] === DRAG_BAR).map(([, b]) => decls(b))
    expect(bar, 'the chart drag bar is not lifted').toHaveLength(1)
    for (const t of ['--text-muted', '--ut-gold', '--accent', '--border', '--widget-text', '--widget-text-strong']) {
      expect(bar[0].get(t), t).toMatch(/^var\(--pg-/)
    }
    expect(bar[0].get('background')).toBe(GROUND)
  })

  it('a bottom-docked header over a gradient cannot keep its canvas inks: every var WidgetHost sets inline is !important here', () => {
    // review, 2026-11-07: inline custom properties beat a class, so without this the bar
    // went white while its tab labels kept the dark canvas's light grey
    // (2026-12-19) WidgetHost's header vars are `chromeStyleVars(bottomChrome, { panel: false })` (pane/headerChrome.js, one
    // list shared with every chart header scope): every var it sets before its popup (`panel`) block
    const host = read('pages/charts/WidgetHost.jsx')
    expect(host).toMatch(/const headerStyle = chromeStyleVars\(bottomChrome, \{ panel: false \}\)/)
    const src = read('components/chart/pane/headerChrome.js')
    const fn = src.slice(src.indexOf('export function chromeStyleVars'))
    const inline = [...fn.slice(0, fn.indexOf('...(panel &&')).matchAll(/'(--widget-[\w-]+)'/g)].map((m) => m[1])
    expect(inline.length, 'the inline header vars were found').toBeGreaterThan(4)
    const bar = rules(WS).filter(([sels]) => sels.length === 1 && sels[0] === DRAG_BAR).map(([, b]) => decls(b))[0]
    for (const t of new Set(inline)) expect(ground(bar.get(t)), t).toMatch(/^var\(--pg-[\w-]+\)\s*!important$/)
  })

  it('every token the dark block re-asserts is pointed back at the page, through its --pg- twin', () => {
    const darkened = [...DARK_BLOCK.keys()].filter((k) => k.startsWith('--'))
    expect(darkened.length).toBeGreaterThan(30)
    const missing = darkened.filter((t) => LIFT.get(t) !== `var(--pg-${t.slice(2)})`)
    expect(missing, 'darkened by the widget block but not lifted on the chrome rows').toEqual([])
    // a twin may carry a TOKEN fallback (`var(--tick-up-bg, var(--gain-bg))`): the tick tints
    // are set by some themes only, and the terminal theme rail requires every read to resolve
    const bare = (v) => (v || '').replace(/^var\((--[\w-]+),\s*var\(--[\w-]+\)\)$/, 'var($1)')
    const unbound = darkened.filter((t) => bare(ALIASES.get(`--pg-${t.slice(2)}`)) !== `var(${t})`)
    expect(unbound, 'a --pg- twin is not declared on the light <html> as the page token').toEqual([])
  })

  it('the canvas-derived chrome family and --accent are the page\'s on those rows too', () => {
    // and every ink a dark canvas's header scope sets (the ticker beside a company's name was white on these white rows)
    expect(Object.keys(SITE_HEADER_INK)).toContain('--chart-title-ink')
    for (const t of ['--widget-canvas', '--widget-text', '--widget-text-strong', '--widget-accent',
      '--widget-divider', '--widget-popup-bg', '--accent', ...Object.keys(SITE_HEADER_INK)]) {
      expect(ground(LIFT.get(t)), t).toMatch(/^var\(--pg-/)
    }
    expect(LIFT.get('background')).toBe(GROUND)
  })

  it('the canvas is NOT lifted: nothing in the lift names the chart fill or the drawing toolbar', () => {
    const lifted = rules(WS).filter(([sels]) => sels.some((s) => s.startsWith(SCOPE) && /chartFill|toolbar|legend/i.test(s)))
    expect(lifted).toEqual([])
  })

  it('every light theme: each ink the rows use clears 4.5:1 on the page header surface', () => {
    const inks = {
      'tf / labels / session (--text-muted)': 'var(--text-muted)',
      'hover (--text)': 'var(--text)',
      'title, values, clock (--text-bright)': 'var(--text-bright)',
      'active TF (--ut-gold)': 'var(--ut-gold)',
      'up (--success-ink)': 'var(--success-ink)',
      'down (--danger-ink)': 'var(--danger-ink)',
    }
    expect(failures(inks, ['--bg-elevated'])).toEqual([])
    // the extended-hours pill sits on --bg-surface
    expect(failures({ up: 'var(--success-ink)', down: 'var(--danger-ink)' }, ['--bg-surface'])).toEqual([])
  })

  it('a light chart keeps its own colour behind its header, and every ink the rows use still reads on it', () => {
    const light = CHART_THEMES.filter((t) => t.family === 'light')
    expect(light.length).toBeGreaterThan(5)
    const out = []
    for (const { name, bg } of light) {
      expect(lightHeadVars(bg), name).toEqual({ '--chart-light-canvas': bg })
      expect(chartHeaderStyleVars(canvasEntry(bg))['--chart-light-canvas'], name).toBe(bg)
      const under = parseColor(bg).rgb
      for (const [theme, vars] of LIGHT_THEMES) for (const ink of ['--text-muted', '--text', '--text-bright', '--ut-gold', '--success-ink', '--danger-ink']) {
        const r = contrast(opaque(`var(${ink})`, vars, under), under)
        if (r < 4.5) out.push(`${theme} ${ink} on ${name} ${r.toFixed(2)}`)
      }
    }
    expect(out).toEqual([])
    // a dark chart, and one whose colour is not known: never an outer chart's
    for (const bg of ['#0e0f0d', undefined]) expect(lightHeadVars(bg)).toEqual({ '--chart-light-canvas': 'initial' })
    expect(chartHeaderStyleVars(canvasEntry('#0e0f0d'))['--chart-light-canvas']).toBe('initial')
    expect(read('pages/charts/WidgetHost.jsx')).toMatch(/\.\.\.lightHeadVars\(chrome\?\.canvas\)/)
    // and a dark chart is outside every rule that puts the page's colours on a chart's header
    expect(read('pages/charts/WidgetHost.jsx')).toMatch(/data-dark-chart=\{active\.type === 'chart' && chrome\?\.canvas && darkCanvas \? '' : undefined\}/)
    const page = rules(WS).filter(([sels, b]) => sels.some((s) => s.startsWith(SCOPE) && s !== SCOPE) && /--pg-|-ink\)/.test(b))
    expect(page.length).toBeGreaterThan(5)
    for (const [sels] of page) for (const s of sels.filter((x) => x.startsWith(SCOPE))) expect(s.startsWith(CHART), s).toBe(true)
  })

  it('the inline chart colours on those rows are overridden with the same inks as the popup header', () => {
    const want = {
      [`${CHART} .chartWidget > .chartHeaderTop [data-day-gain='up']`]: ['color', 'var(--success-ink) !important'],
      [`${CHART} .chartWidget > .chartHeaderTop [data-day-gain='down']`]: ['color', 'var(--danger-ink) !important'],
      [`${CHART} .chartWidget > .chartHeaderTop [data-testid='sym-label']`]: ['color', 'var(--text-bright) !important'],
      [`${CHART} .chartWidget > .tfBar .chartMetaVal`]: ['color', 'var(--text-bright) !important'],
      [`${CHART} .chartWidget > .tfBar .chartMetaVal[data-sign='neg']`]: ['color', 'var(--danger-ink) !important'],
      [`${CHART} .chartWidget > .chartHeaderTop [data-delisted]`]: ['color', 'var(--ut-gold) !important'],
    }
    for (const [sel, [prop, val]] of Object.entries(want)) {
      expect(ruleFor(WS, sel).pop()?.get(prop), sel).toBe(val)
    }
    // the delisted badge carries the hook the rule names
    expect(read('components/chart/pane/ChartIdentityRow.jsx')).toMatch(/data-delisted=""/)
  })

  it('a chart opened off /charts wears the same light header: its own canvas vars are overruled, its inline colours too', () => {
    // (2026-12-28) since 2026-12-19 a pane off the board (a trade, a note, a ticker window) draws the board's header in a scope
    // of its own, with the vars of its canvas inline: a dark chart's header, in the light page's inks (1.1 to 2.8:1).
    const pane = ruleFor(WS, `${LIGHT} .widgetIntegrated.paneHeadScope`).find((d) => d.has('--widget-canvas'))
    expect(pane, 'the light pane header block is gone').toBeTruthy()
    const src = read('components/chart/pane/headerChrome.js')
    const fn = src.slice(src.indexOf('export function chromeStyleVars'), src.indexOf('/** The chart HEADER\'s ink'))
    const inline = new Set([...[...fn.matchAll(/'(--widget-[\w-]+)'/g)].map((m) => m[1]), ...Object.keys(SITE_HEADER_INK)])
    expect(inline.size, 'the inline header vars were found').toBeGreaterThan(9)
    for (const t of inline) expect(ground(pane.get(t)), t).toMatch(/^var\(--(?!pg-)[\w-]+\)\s*!important$/)
    // each inline chart colour the board's light header overrules, this one does as well, with the same ink
    const board = rules(WS).filter(([sels]) => sels.some((s) => s.startsWith(`${CHART} .chartWidget > `) && /\[data-|\.chartMetaVal|\.chartDayGainExt/.test(s.slice(CHART.length))))
    expect(board.length).toBeGreaterThan(6)
    for (const [sels] of board) expect(sels.some((s) => s.startsWith(`${LIGHT} .paneHeadScope `)), sels.join(', ')).toBe(true)
    // the timeframes and the company's name, dimmed on a dark header, are the page's grey itself on both light ones
    const quiet = rules(WS).filter(([sels, body]) => sels.some((s) => s.startsWith(LIGHT) && s.includes('.tfBtn:not(')) && /--text-muted/.test(decls(body).get('color') || ''))
    expect(quiet.length).toBe(1)
    expect(quiet[0][0].some((s) => s.startsWith(`${LIGHT} .widgetIntegrated.paneHeadScope `))).toBe(true)
    expect(read('components/chart/pane/ChartPane.jsx')).toMatch(/\$\{styles\.widgetIntegrated\} \$\{styles\.paneHeadScope\}/)
  })

  it('CONTROL: the dark widget ink fails on the light header (the arithmetic can fail)', () => {
    const fails = failures({ 'dark muted': DARK_BLOCK.get('--text-muted'), 'dark gold': DARK_BLOCK.get('--ut-gold') }, ['--bg-elevated'])
    expect(fails.some((f) => /^light dark muted /.test(f)), fails.join('\n')).toBe(true)
    expect(fails.some((f) => /^light dark gold /.test(f)), fails.join('\n')).toBe(true)
  })
})

describe('B2: Chart Settings follows the light page', () => {
  // (2026-12-28) One set of names (--cs-*) paints the whole window, its Indicators tab included. The names are graphite by
  // default and the page's own surfaces and inks (--set-*, styles/signature.css) in a light theme and in the Journal.
  const NAMES = ruleFor(CSM, '.panel').find((d) => d.has('--cs-panel'))
  const PAGE = ruleFor(CSM, `${LIGHT} .panel[data-page-look]`)
  const LOOK = new Map([...(NAMES || []), ...PAGE.flatMap((d) => [...d])].map(([k, v]) => [k, v.replace(/\s*!important$/, '')]))
  const ROOT_MENU = [...new Set([...TOKENS.matchAll(/(--menu-[\w-]+)\s*:/g)].map((m) => m[1]))]
  const isLight = new Set(LIGHT_THEMES.map(([n]) => n))
  const WINDOWS = Object.entries(signatureThemes()).filter(([n]) => isLight.has(n)).map(([n, vars]) => [n, new Map([...vars, ...LOOK])])

  it('every --menu-* token :root defines is the window\'s own, above the dark palette it is handed inline', () => {
    expect(NAMES, 'the window\'s names are gone').toBeTruthy()
    expect(PAGE.length, 'the light Chart Settings block is gone').toBeGreaterThan(0)
    expect(ROOT_MENU.length).toBeGreaterThan(10)
    const said = new Map([...NAMES, ...PAGE.flatMap((d) => [...d])])
    expect(ROOT_MENU.filter((t) => !said.has(t)), 'a menu token would stay dark inside the light dialog').toEqual([])
    // ChartPane hands the dialog the dark palette INLINE, so each must be !important to win
    expect(ROOT_MENU.filter((t) => !/!important$/.test(said.get(t)))).toEqual([])
  })

  it('in a light theme every name leads to a page token: a catalog light theme carries its own', () => {
    const names = [...NAMES.keys()].filter((k) => k.startsWith('--cs-') && !['--cs-scheme', '--cs-tick'].includes(k))
    expect(names.length).toBeGreaterThan(10)
    const literal = names.filter((k) => !/var\(--(set-|text|field-edge)/.test(LOOK.get(k)))
    expect(literal, 'a graphite name was left in the light window').toEqual([])
    expect(LOOK.get('--cs-scheme')).toBe('light')
    // and the Journal asks for the same names in any theme, on the window's outermost element (menusOf.js)
    const journal = rules(CSM).find(([sels]) => sels.includes(":global([data-menus='theme']) .panel[data-page-look]"))
    expect(journal?.[0]).toContain(`${LIGHT} .panel[data-page-look]`)
  })

  it('every light theme: each text tier and the accent clear 4.5:1 on the panel, its cards and its chosen rows', () => {
    const fails = []
    for (const [name, vars] of WINDOWS) {
      for (const s of ['--cs-panel', '--cs-card', '--cs-card-hi', '--cs-sel', '--cs-well']) {
        const bg = opaque(`var(${s})`, vars, [255, 255, 255])
        for (const ink of ['--cs-text', '--cs-bright', '--cs-rest', '--cs-dim', '--cs-faint', '--menu-accent']) {
          const r = contrast(opaque(`var(${ink})`, vars, bg), bg)
          if (r < 4.5) fails.push(`${name} ${ink} on ${s} ${r.toFixed(2)}`)
        }
      }
    }
    expect(WINDOWS.length).toBe(LIGHT_THEMES.length)
    expect(fails).toEqual([])
  })

  it('the tiers stay tiers: text > dim > faint on the panel in the default light theme', () => {
    const vars = WINDOWS.find(([n]) => n === 'light')[1]
    const bg = opaque('var(--cs-panel)', vars, [255, 255, 255])
    const r = (k) => contrast(opaque(`var(${k})`, vars, bg), bg)
    expect(r('--menu-text')).toBeGreaterThan(r('--menu-text-dim'))
    expect(r('--menu-text-dim')).toBeGreaterThanOrEqual(r('--menu-text-faint'))
  })

  it('the Charts widget settings borrow the shell and stay graphite', () => {
    expect(read('pages/charts/density/WidgetSettingsWindow.jsx')).toMatch(/ms\.panel/)
    expect(read('pages/charts/density/WidgetSettingsWindow.jsx')).not.toMatch(/data-page-look/)
    expect(read('components/chart/ChartSettingsModal.jsx')).toMatch(/data-page-look=""/)
  })

  it('no white wash is left as a literal: the faint fills ride --csm-ink, which is black on light', () => {
    // A literal inside a var() FALLBACK is not painted while the token is defined (every
    // --menu-* is, on :root and in the light block), so only text outside var() counts.
    const outsideVar = (line) => {
      let out = ''
      let i = 0
      while (i < line.length) {
        const at = line.indexOf('var(', i)
        if (at < 0) { out += line.slice(i); break }
        out += line.slice(i, at)
        let d = 1
        let j = at + 4
        while (j < line.length && d) { if (line[j] === '(') d += 1; else if (line[j] === ')') d -= 1; j += 1 }
        out += 'V'
        i = j
      }
      return out
    }
    const left = CSM.split('\n').filter((l) => /rgba\(255,\s*255,\s*255/.test(outsideVar(l)))
    expect(left, 'a literal white wash would vanish on the light panel').toEqual([])
    expect(LOOK.get('--csm-ink')).toBe('0 0 0')
    expect(CSM).toMatch(/rgb\(var\(--csm-ink, 255 255 255\) \/ 0\.045\)/)   // the selected inspector row
    // --uct-border is undefined, so ITS fallback is painted: it must be the ink wash too
    expect(CSM).toMatch(/var\(--uct-border, rgb\(var\(--csm-ink, 255 255 255\) \/ 0\.14\)\)/)
    // CONTROL: the scan sees a bare literal
    expect(outsideVar('  background: rgba(255, 255, 255, 0.05);')).toMatch(/rgba\(255/)
  })

  it('the dialog\'s native select follows it to light', () => {
    expect(ruleFor(CSM, `${LIGHT} .sizeSelect`).pop()?.get('color-scheme')).toBe('light')
  })

  it('the dark themes are untouched: :root still carries the dark menu palette', () => {
    const root = decls([...TOKENS.matchAll(/:root\s*\{([^]*?)\n\}/g)][0][1])
    expect(root.get('--menu-bg')).toBe('#0e0e10')
    expect(root.get('--menu-text')).toBe('#ededed')
  })
})
