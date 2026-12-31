// The top bar's menus (Widgets, Layouts, Tools; the Screener draws the same ones) are a dark panel on every theme. A colour
// a row takes from the theme must therefore be its dark value there. Until 2026-12-28 the light theme's own reached them:
// the check mark of the open board was dark green on near-black, 2.3:1.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { allThemes, parseColor, resolveVars } from '../terminal/a11y/__tests__/terminalContrast'
import { contrast } from '../../styles/__tests__/contrastMath'
import { APP_THEMES } from '../../styles/appThemes'

const css = readFileSync(join(globalThis.process.cwd(), 'src/pages/charts/ChartsWorkspace.module.css'), 'utf8').replace(/\r\n/g, '\n').replace(/\/\*[\s\S]*?\*\//g, '')
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(m => [m[1].split(',').map(s => s.trim()), m[2]])
const PIN = ":global([data-theme='light']) .tbMenu"
const pins = new Map(rules.filter(([sels]) => sels.includes(PIN)).flatMap(([, body]) => [...body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map(m => [m[1], m[2].trim()])))

// What the menus are made of: their own rules, and the shared rows and marks they hold.
const ROWS = /\.(tbMenu|addMenuItem|addMenuGroupLabel|menuRow|menuDel|delConfirm\w*|boardBoundNote|tbCheck|tbGlyph|tbHint|tbLbl|tbBack|wOnBoard\w*|wAddChip)\b/
const inMenu = rules.filter(([sels]) => sels.some(s => ROWS.test(s) && !s.includes('data-theme') && !/\.wtabAddMenu \./.test(s)))
const themes = Object.fromEntries(Object.entries(allThemes()).map(([name, raw]) => [name, new Map(raw)]))
const dark = themes.dark || themes.default || themes.root
const light = Object.entries(themes).filter(([name]) => name === 'light' || APP_THEMES.some(t => `uct:${t.id}` === name && t.family === 'light'))
const used = [...new Set(inMenu.flatMap(([, body]) => [...body.matchAll(/var\((--[\w-]+)/g)].map(m => m[1])))]

// The bar's small menus with their own files (the Workspace / Multi Chart switch, the grid's). Their panel is the menus' own
// dark one, so every ink on it must be a menu ink: until 2026-12-30 the light theme's text was the fallback, black on black.
describe('the bar\'s other menus', () => {
  it.each(['ModeMenu', 'LayoutDock', 'grid/GridTabs', 'grid/GroupChip', 'grid/PageBar'])('%s: a menu ink never falls back to the page\'s', (file) => {
    const text = readFileSync(join(globalThis.process.cwd(), `src/pages/charts/${file}.module.css`), 'utf8')
    expect(text).toMatch(/var\(--menu-text/)
    expect(text.match(/var\(--menu-[\w-]+,\s*[^;]*?--(text|ut)[\w-]*/g) || []).toEqual([])
  })
})

describe('the menus over the board, on the light theme', () => {
  it('reads real rules, the dark theme and at least one light one', () => {
    expect(inMenu.length).toBeGreaterThan(40)
    expect(dark?.get('--ut-gold')).toBe('#dcbb5e')
    expect(light.length).toBeGreaterThan(0)
  })
  it('every colour the rows take from the theme is one there that no theme changes', () => {
    const themed = used.filter(v => dark.has(v) && light.some(([, vars]) => vars.get(v) !== dark.get(v)))
    expect(themed).toEqual(expect.arrayContaining(['--ut-gold', '--ut-green-bright', '--text-bright']))
    const same = v => pins.has(v) && light.every(([, vars]) => resolveVars(pins.get(v), vars) === resolveVars(pins.get(v), dark))
    expect(themed.filter(v => !same(v))).toEqual([])
  })
  it('so the open board\'s check mark and a pointed-at icon are clear on the panel', () => {
    for (const [name, vars] of light) {
      const all = new Map([...vars, ...pins])
      for (const ink of ['--ut-green-bright', '--ut-gold', '--text-bright', '--text-muted', '--danger-ink'])
        for (const panel of ['#111214', '#1a1b1f']) {
          const on = v => parseColor(resolveVars(v, all)).rgb
          expect(contrast(on(`var(${ink})`), on(panel)), `${ink} on ${panel}, ${name}`).toBeGreaterThan(4.5)
        }
      const on = v => parseColor(resolveVars(v, all)).rgb
      expect(contrast(on('var(--bg)'), on('var(--loss)')), `Delete, asked twice, ${name}`).toBeGreaterThan(4.5)
    }
  })
})
