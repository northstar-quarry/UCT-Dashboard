import { describe, expect, it } from 'vitest'
import { LAYOUT_SETTINGS, RESET_COLOURS, colourPatch, colourVars, coloursOf, frameLook, inkFor, layoutOf, layoutPatch, themeColours, themePatch } from './widgetColours'
import { themeVars } from './journalLook'
import { cleanBag } from './boardModel'
import { CHART_THEMES } from '../../../components/chart/chartThemes'

describe("a widget's own colours and layout", () => {
  it('reads nothing as "follow the board", and anything that is not a colour as nothing', () => {
    expect(coloursOf(undefined)).toEqual({ bg: null, bg2: null, ink: null, up: null, down: null, theme: null })
    expect(coloursOf({ 'c.bg': 'red', 'c.ink': '#12', 'c.up': '#0f0', 'c.theme': 'no-such' })).toEqual({ bg: null, bg2: null, ink: null, up: '#0f0', down: null, theme: null })
    expect(frameLook({})).toEqual({ style: undefined, attrs: {}, custom: false })
  })
  it('a card colour brings readable ink with it; a light card gets dark ink, and every grey follows the ink', () => {
    const light = colourVars({ bg: '#ffffff' })
    for (const k of ['--jb-soft', '--jb-muted', '--jb-line']) expect(light[k]).toContain('#16171a')
    expect(colourVars({ bg: '#ffffff' })['--jb-ink']).toBe('#16171a')
    expect(colourVars({ bg: '#101820' })['--jb-ink']).toBe('#ededed')
    expect(inkFor('#fff')).toBe('#16171a')
    expect(colourVars({ bg: '#101820', bg2: '#000000' })['--jb-card']).toBe('linear-gradient(180deg, #101820, #000000)')
    expect(colourVars({ up: '#00ff00', down: '#ff0000' })).toMatchObject({ '--gain': '#00ff00', '--loss': '#ff0000' })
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
    // the board's theme and one widget's copy of it are the same variables
    expect(themeVars(t.id)).toEqual(colourVars(themeColours(t.id)))
    expect(themePatch({ id: 'nope' })).toEqual({})
  })
  it('layout overrides are the Charts widget overrides, stamped on the frame', () => {
    expect(layoutOf({ 'dn.header': 'compact', 'dn.rows': 'dense', 'dn.gap': 'tight', 'dn.text': 'huge' })).toEqual({ header: 'compact', rows: 'dense' })
    expect(frameLook({ 'dn.header': 'hover' }).attrs).toEqual({ 'data-dn-header': 'hover' })
    expect(layoutPatch('header', null)).toEqual({ 'dn.header': undefined })
    // a Charts-only part (search boxes, footers, logos) is never offered or stamped on a Journal widget
    expect(layoutOf({ 'dn.search': 'hidden', 'dn.footer': 'hidden', 'dn.logos': 'hidden' })).toEqual({})
    expect(LAYOUT_SETTINGS.map(x => x.id)).toEqual(['header', 'headerIcon', 'rows', 'text', 'numbers', 'dividers', 'stripes'])
  })
  it('every key survives the board model\'s cleaning of a widget\'s opts, and Reset names them all', () => {
    const opts = { ...themePatch(CHART_THEMES[0]), 'c.ink': '#ffffff', 'dn.header': 'compact', 'dn.text': 'large' }
    const kept = cleanBag(Object.fromEntries(Object.entries(opts).filter(([, v]) => v !== undefined)))
    expect(coloursOf(kept).theme).toBe(CHART_THEMES[0].id)
    expect(layoutOf(kept)).toEqual({ header: 'compact', text: 'large' })
    for (const k of Object.keys(kept)) expect(Object.hasOwn(RESET_COLOURS, k)).toBe(true)
  })
})
