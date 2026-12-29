import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { INKS, LAYOUT_SETTINGS, RESET_COLOURS, layoutSettingsFor, colourPatch, colourVars, coloursOf, frameLook, inkFor, layoutOf, layoutPatch, themeColours, themePatch } from './widgetColours'
import { pairFor } from './journalLook'
import { cleanBag } from './boardModel'
import { PARTS } from './parts'
import { CHART_THEMES } from '../../../components/chart/chartThemes'
import { contrastRatio } from '../../../lib/theme'
import { UPDOWN_PALETTES } from '../../../lib/displayPrefs'

const PAIRS = UPDOWN_PALETTES.map(p => p.id)
// Every UCT theme, and the colours that are hardest to write on: mid greys, and strong hues no theme would use.
const CARDS = [...CHART_THEMES.map(t => [t.id, themeColours(t.id)]),
  ...['#ffffff', '#000000', '#777777', '#7f7f7f', '#808080', '#8a8a8a', '#404040', '#c0c0c0', '#ff8800', '#00aa55', '#ffee00', '#1144ff', '#ff00aa', '#556b2f'].map(bg => [bg, { bg }]),
  ['white to black', { bg: '#ffffff', bg2: '#9a9a9a' }]]
const WORDS = ['--text', '--text-bright', '--text-heading', '--text-muted', '--text-dim', '--set-text', '--set-bright', '--set-rest', '--set-dim', '--set-faint',
  '--set-up', '--set-down', '--gain', '--loss', '--success-ink', '--danger-ink', '--info', '--ind-warn', '--set-good', '--set-bad', '--error-ink', '--set-warn', '--warn', '--ut-gold', '--set-blue', '--set-violet', '--set-teal', '--set-orange']

describe("a widget's own colours and layout", () => {
  it('reads nothing as "follow the board", and anything that is not a colour as nothing', () => {
    expect(coloursOf(undefined)).toEqual({ bg: null, bg2: null, ink: null, up: null, down: null, theme: null })
    expect(coloursOf({ 'c.bg': 'red', 'c.ink': '#12', 'c.up': '#0f0', 'c.theme': 'no-such' })).toEqual({ bg: null, bg2: null, ink: null, up: '#0f0', down: null, theme: null })
    expect(frameLook({})).toEqual({ style: undefined, attrs: {}, custom: false })
  })
  it('a card colour brings readable ink with it; a light card gets dark ink', () => {
    expect(colourVars({ bg: '#ffffff' })).toMatchObject({ '--set-text': INKS.light.text, '--text': INKS.light.text, colorScheme: 'light' })
    expect(colourVars({ bg: '#101820' })).toMatchObject({ '--set-text': INKS.dark.text, '--text': INKS.dark.text, colorScheme: 'dark' })
    expect([inkFor('#fff'), inkFor('#101820'), inkFor('nonsense')]).toEqual([INKS.light.text, INKS.dark.text, INKS.dark.text])
    expect(colourVars({ bg: '#101820', bg2: '#000000' })['--jb-card']).toBe('linear-gradient(180deg, #101820, #000000)')
    // no card colour of its own: only what was picked, and the rest follows the member's theme
    expect(colourVars({ up: '#00ff00', down: '#ff0000' })).toMatchObject({ '--gain': '#00ff00', '--loss': '#ff0000' })
    expect(colourVars({ up: '#00ff00' })).not.toHaveProperty('--loss')
    expect(colourVars({ up: '#00ff00' })).not.toHaveProperty('--text')
    expect(colourVars({})).toEqual({})
  })
  it('on any card a member can make, every word, gain, loss, warning and gold reads 4.5:1 on every ground it can land on', () => {
    const low = []
    for (const [name, c] of CARDS) for (const pair of PAIRS) {
      const v = colourVars({ ...c, pair })
      for (const ground of [c.bg, c.bg2 || c.bg, v['--set-card'], v['--set-raised'], v['--set-well'], v['--bg'], v['--bg-elevated']]) {
        for (const k of WORDS) { const r = contrastRatio(v[k], ground); if (!(r >= 4.5)) low.push(`${name} ${pair} ${k} ${v[k]} on ${ground}: ${r.toFixed(2)}`) }
      }
    }
    expect(low).toEqual([])
  })
  it('control: the inks a card starts from do not read on every card, so moving them is what makes the rule above hold', () => {
    expect(contrastRatio(INKS.dark.error, '#808080')).toBeLessThan(4.5)
    expect(contrastRatio(INKS.light.gold, '#c0c0c0')).toBeLessThan(4.5)
  })
  it('a card keeps the member\'s own words and colours where they read, and lifts an up or a down that does not', () => {
    const v = colourVars({ bg: '#101820', ink: '#ffd9a0', up: '#00aaff', down: '#401010' })
    expect(v).toMatchObject({ '--text': '#ffd9a0', '--text-bright': '#ffd9a0', '--gain': '#00aaff' })
    expect(v['--loss']).not.toBe('#401010')
    expect(contrastRatio(v['--loss'], '#101820')).toBeGreaterThanOrEqual(4.5)
  })
  it('starts from the app\'s own inks: styles/tokens.css and styles/signature.css', () => {
    const read = f => readFileSync(join(globalThis.process.cwd(), 'src', 'styles', f), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    const names = (css, at) => { const i = css.indexOf(at); expect(i, at).toBeGreaterThan(-1); return Object.fromEntries([...css.slice(css.indexOf('{', i) + 1, css.indexOf('}', i)).matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map(m => [m[1], m[2].trim().toLowerCase()])) }
    const real = (set, v) => { const m = /^var\((--[\w-]+)\)$/.exec(v); return m ? real(set, set[m[1]]) : v }       // a name that reads another
    const tokens = read('tokens.css'); const sig = read('signature.css')
    const dark = { ...names(tokens, ':root {'), ...names(sig, '\n:root,') }; const light = names(tokens, '[data-theme="light"] {')
    expect(INKS.dark).toMatchObject({ text: dark['--set-text'], bright: dark['--set-bright'], gold: dark['--ut-gold'], warn: dark['--set-warn'], error: dark['--set-bad'], good: dark['--set-good'],
      blue: dark['--set-blue'], violet: dark['--set-violet'], teal: dark['--set-teal'], orange: dark['--set-orange'] })
    const paper = names(sig, "[data-theme='light'],")
    expect(INKS.light).toMatchObject({ blue: paper['--set-blue'], violet: paper['--set-violet'], teal: paper['--set-teal'], orange: paper['--set-orange'] })
    expect(INKS.light).toMatchObject({ text: light['--text'], bright: light['--text-bright'], gold: light['--ut-gold'], warn: light['--warn'], error: real(light, light['--error-ink']), good: light['--success-ink'] })
    expect(INKS.dark.pairs['green-red']).toEqual([dark['--set-up'], dark['--set-down']])
    expect(INKS.light.pairs['green-red']).toEqual([real(light, light['--success-ink']), real(light, light['--danger-ink'])])
    expect(Object.keys(INKS.dark.pairs).sort()).toEqual([...PAIRS].sort())
    for (const id of PAIRS.filter(x => x !== 'green-red')) {
      const d = names(tokens, `:root[data-updown="${id}"] {`); const l = names(tokens, `:root[data-updown="${id}"][data-theme="light"] {`)
      expect(INKS.dark.pairs[id], id).toEqual([d['--success-ink'], d['--danger-ink']])
      expect(INKS.light.pairs[id], id).toEqual([l['--success-ink'], l['--danger-ink']])
    }
  })
  it('changing a colour by hand forgets the theme; clearing it stores nothing', () => {
    expect(colourPatch('bg', '#123456')).toStrictEqual({ 'c.bg': '#123456', 'c.theme': undefined })
    expect(colourPatch('bg', null)).toStrictEqual({ 'c.bg': undefined, 'c.theme': undefined })
  })
  it('a UCT theme writes its colours and its name, and the board theme reads the same rule', () => {
    const t = CHART_THEMES.find(x => x.bgGradient) || CHART_THEMES[0]
    const patch = themePatch(t)
    expect(patch['c.theme']).toBe(t.id)
    expect(patch['c.bg']).toBe(themeColours(t.id).bg)
    expect(coloursOf(patch).theme).toBe(t.id)
    // a card the board's theme colours and one the member gave the same theme are the same card
    expect(frameLook({}, { board: themeColours(t.id) }).style).toEqual(frameLook(patch).style)
    expect(themePatch({ id: 'nope' })).toEqual({})
  })
  it('the board\'s theme colours every filled card, a card\'s own colours win over it, and a card with no fill keeps the page\'s', () => {
    const board = themeColours(CHART_THEMES.find(x => !x.bgGradient)?.id || CHART_THEMES[0].id)
    expect(frameLook({}, { board }).style['--jb-card']).toBe(colourVars(board)['--jb-card'])
    expect(frameLook({}, { board, filled: false }).style).toBeUndefined()
    expect(frameLook({ 'c.bg': '#203040' }, { board }).style['--set-card']).toBe('#203040')
    expect(frameLook({ 'c.up': '#00aaff' }, { board }).style).toMatchObject({ '--gain': '#00aaff', '--set-card': colourVars(board)['--set-card'] })
    expect(frameLook({}, { board }).custom).toBe(false)             // the board's look is not the widget's own
  })
  it('a member who picked colours they can tell apart has them on every card: a theme\'s own pair gives way, a hand-picked one does not', () => {
    const t = CHART_THEMES.find(x => themeColours(x.id).up && themeColours(x.id).down); const c = themeColours(t.id)
    const plain = frameLook({}, { board: c }).style; const blue = frameLook({}, { board: c, pair: 'blue-orange' }).style
    expect(plain['--gain']).toBe(colourVars(c)['--gain'])
    expect(blue['--gain']).toBe(colourVars({ bg: c.bg, bg2: c.bg2, ink: c.ink, pair: 'blue-orange' })['--gain'])
    expect(blue['--gain']).not.toBe(plain['--gain'])
    expect(frameLook(themePatch(t), { pair: 'blue-orange' }).style['--gain']).toBe(blue['--gain'])
    expect(frameLook({ 'c.bg': '#101820', 'c.up': '#00ff88' }, { pair: 'blue-orange' }).style['--gain']).toBe('#00ff88')
  })
  it('the pair is the app-wide one, or the blue and orange a member once picked for the Journal alone', () => {
    expect(pairFor({}, undefined)).toBe('green-red')
    expect(pairFor({ palette: 'blue' }, undefined)).toBe('blue-orange')
    expect(pairFor({ palette: 'blue' }, 'red-green')).toBe('red-green')
    expect(pairFor({}, 'blue-orange')).toBe('blue-orange')
    expect(pairFor(undefined, 'nonsense')).toBe('green-red')
  })
  it('layout overrides are the Charts widget overrides, stamped on the frame', () => {
    expect(layoutOf({ 'dn.header': 'compact', 'dn.rows': 'dense', 'dn.gap': 'tight', 'dn.text': 'huge' })).toEqual({ header: 'compact', rows: 'dense' })
    expect(frameLook({ 'dn.header': 'hover' }).attrs).toEqual({ 'data-dn-header': 'hover' })
    expect(layoutPatch('header', null)).toEqual({ 'dn.header': undefined })
    // a Charts-only part (search boxes, footers, logos) is never offered or stamped on a Journal widget
    expect(layoutOf({ 'dn.search': 'hidden', 'dn.footer': 'hidden', 'dn.logos': 'hidden' })).toEqual({})
    expect(LAYOUT_SETTINGS.map(x => x.id)).toEqual(['header', 'rows', 'text', 'numbers', 'dividers', 'stripes'])
  })
  it('only a widget with rows is offered what changes rows', () => {
    const ids = (of) => layoutSettingsFor(of).map(x => x.id)
    for (const of of [{ kind: 'table' }, { kind: 'list' }, { kind: 'part', part: 'open-book' }, { kind: 'part', part: 'trade-log' }]) expect(ids(of)).toHaveLength(6)
    for (const of of [{ kind: 'number' }, { kind: 'line' }, { kind: 'heat' }, { kind: 'bar' }, { kind: 'part', part: 'month-calendar' }]) expect(ids(of)).toEqual(['header', 'text', 'numbers'])
    // of the pieces the Journal really has: the three whose rows the board's and Charts' own rules reach
    expect(PARTS.filter(w => ids({ kind: 'part', part: w.part }).includes('rows')).map(w => w.part).sort()).toEqual(['market-context', 'open-book', 'trade-log'])
  })
  it('every key survives the board model\'s cleaning of a widget\'s opts, and Reset names them all', () => {
    const opts = { ...themePatch(CHART_THEMES[0]), 'c.ink': '#ffffff', 'dn.header': 'compact', 'dn.text': 'large' }
    const kept = cleanBag(Object.fromEntries(Object.entries(opts).filter(([, v]) => v !== undefined)))
    expect(coloursOf(kept).theme).toBe(CHART_THEMES[0].id)
    expect(layoutOf(kept)).toEqual({ header: 'compact', text: 'large' })
    for (const k of Object.keys(kept)) expect(Object.hasOwn(RESET_COLOURS, k)).toBe(true)
  })
})

// A heading that stays put while rows pass under it, a fade at a card's foot and the small marks on a chart are drawn on
// `--jb-ground`: it has to be what is really behind them, for every kind of card.
describe("--jb-ground is the card's real ground", () => {
  const css = readFileSync(join(globalThis.process.cwd(), 'src/pages/journal-2-0/board/Board.module.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
  const rule = (sel) => css.split('}').find((r) => r.split('{')[0].trim() === sel)?.split('{')[1] || ''
  it('a plain card: its own colour; one without a fill: the page', () => {
    expect(rule('.w')).toMatch(/--jb-ground: var\(--set-card\);/)
    expect(rule('.w')).toMatch(/background: var\(--jb-card, var\(--set-card\)\);/)
    for (const kind of ['outlined', 'bare']) expect(css).toMatch(new RegExp(`\\.w\\[data-card='${kind}'\\][^{]*\\{ background: transparent;`))
    expect(rule(".w:is([data-card='outlined'], [data-card='bare'])")).toMatch(/--jb-ground: var\(--set-panel\);/)
  })
  it('a colour of its own: that colour, on every kind of card, and the flat middle one of two', () => {
    expect(rule(".w[data-own-colours]:is([data-card='outlined'], [data-card='bare'], [data-card='bare']:hover)")).toMatch(/background: var\(--jb-card, transparent\);/)
    expect(colourVars({ bg: '#101820' })['--jb-ground']).toBe('#101820')
    const two = colourVars({ bg: '#ffffff', bg2: '#9a9a9a' })
    expect(two['--jb-card']).toMatch(/^linear-gradient/)
    expect(two['--jb-ground']).toMatch(/^#[0-9a-f]{6}$/i)
    expect(contrastRatio(two['--jb-ground'], '#ffffff')).toBeGreaterThan(1)
    expect(contrastRatio(two['--jb-ground'], '#9a9a9a')).toBeGreaterThan(1)
  })
})
