// The boards' words can be read in every theme. The Terminal's rail measures every stylesheet against the app's own
// backgrounds and cannot follow `--scr-*`; here each word is measured on what it is drawn on: the Screener's surfaces.
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { expect, it } from 'vitest'
import { allThemes, resolveVars, SURFACES } from '../../../terminal/a11y/__tests__/terminalContrast'
import { failingTextRules } from '../../../terminal/a11y/__tests__/reachableContrast'
import { tileColor } from '../analysis/fields'

const SRC = path.join(process.cwd(), 'src/pages/screener')
const read = f => fs.readFileSync(path.join(SRC, f), 'utf8').replace(/\r\n/g, '\n')
const SHEETS = fs.readdirSync(path.join(SRC, 'workspace'), { recursive: true }).map(f => f.replaceAll('\\', '/')).filter(f => f.endsWith('.css'))
const valuesOf = selector => {
  const css = read('focus/FocusMenus.module.css')
  const at = css.indexOf(selector)
  return [...css.slice(at, css.indexOf('}', at)).matchAll(/(--scr-[a-z-]+):\s*([^;]+);/g)].map(m => [m[1], m[2]])
}
const DARK = valuesOf(':global(:root)'), LIGHT = valuesOf(":global([data-theme='light'])")
const ON = ['--scr-menu', '--scr-card', '--scr-raised', '--scr-well'] // a sheet, a card on it, a hovered row, a box to type in
const app = allThemes()
const isLight = vars => vars.get('--bg-elevated') === app.light.get('--bg-elevated') || Number.parseInt(vars.get('--bg').slice(1, 3), 16) > 128
const themes = Object.fromEntries(Object.entries(app).map(([name, vars]) => {
  const scr = new Map([...vars, ...DARK, ...(isLight(vars) ? LIGHT : [])])
  const drawn = ON.map(s => resolveVars(`var(${s})`, scr))
  const inks = [...scr].filter(([k]) => k.startsWith('--scr-')).map(([k, v]) => [k, resolveVars(v, scr)])
  return [name, new Map([...vars, ...inks, ...SURFACES.map((s, i) => [s, drawn[i]])])]
}))
// Widget settings is dark in every theme (density/WidgetSettingsWindow.module.css pins it), and `.place` is a card in it.
const inWindow = { window: new Map([...app.dark, ['--menu-text', '#ededed'], ...SURFACES.map(s => [s, '#17181a'])]) }
const failing = (file, css) => failingTextRules(file, css, themes).filter(r => !r.selector.startsWith('.place'))
  .concat(failingTextRules(file, css, inWindow).filter(r => r.selector.startsWith('.place')))
 .map(r => `${file} ${r.selector}: ${r.unreadable || `${r.worst.toFixed(2)} in ${r.theme} on ${r.surface}`}`)

it('every word of the boards reads at 4.5 or better on the surface it is drawn on, in every theme', () => {
  expect(SHEETS.length).toBeGreaterThan(4)
  expect(SHEETS).toContain('analysis/Analysis.module.css')
  expect(Object.keys(themes).length).toBeGreaterThan(15)
  expect(SHEETS.flatMap(f => failing(f, read(`workspace/${f}`)))).toEqual([])
})
it('a stock is readable on its heat map tile, at the strongest color a tile takes', () => {
  const ink = read('workspace/analysis/Analysis.module.css').match(/\n\.tile \{[^}]*?[; ]color: ([^;]+);/)[1]
  for (const by of ['--success-ink', '--danger-ink', '--scr-text']) {
    for (const share of [0, 1]) expect(failing('tile.css', `.tile { color: ${ink}; background: ${tileColor(by, share)}; }`), `${by} at ${share}`).toEqual([])
  }
})
it('CONTROL: a word that is too faint is named', () => {
  expect(failing('x.css', '.dim { color: var(--scr-outline); }')).toHaveLength(1)
  expect(failing('x.css', '.place small { color: #55534e; }')).toHaveLength(1)
  expect(failing('tile.css', `.tile { color: var(--scr-faint); background: ${tileColor('--scr-text', 1)}; }`)).toHaveLength(1)
  expect(read('../charts/density/WidgetSettingsWindow.module.css')).toMatch(/--menu-text: #ededed !important/)
})

it('a five-letter symbol fits whole in a one-line list at every width, beside the widest Windows scrollbar', () => {
  const css = read('focus/board/Board.module.css')
  const wide = c => Number(new RegExp(`^\\.${c} \\{[^}]*?width: (?:calc\\()?(\\d+)px`, 'm').exec(css)[1])
  const cells = ['cRadar', 'cPlace', 'cRs', 'cChg', 'cPrice']
  const [gap, right, left] = /^\.row \{[^}]*gap: (\d+)px;[^}]*padding: 0 (\d+)px 0 (\d+)px/m.exec(css).slice(1).map(Number)
  const rules = [...css.matchAll(/@container screener-results \(max-width: (\d+)px\) \{((?:[^{}]*\{[^}]*\})*)/g)].map(m => [Number(m[1]), m[2].match(/[^{}]*\{[^}]*display: none[^}]*\}/g)?.join('') || ''])
  const room = w => {
    const shown = cells.filter(c => !rules.some(([max, body]) => w <= max && body.includes(`.rLine .${c}`)))
    return w - 17 - left - right - shown.reduce((n, c) => n + wide(c) + gap, 0)
  }
  const widths = Array.from({ length: 180 }, (_, i) => 221 + i)
  expect(widths.filter(w => room(w) < 48)).toEqual([])
  expect(room(400)).toBeGreaterThan(room(311)) // it is measuring the sheet, not a constant
})
it('a one-line list has room for "Extended" and the longest caution beside it, wherever it shows the setup', () => {
  const css = read('focus/board/Board.module.css')
  const wide = c => Number(new RegExp(`^\\.${c} \\{[^}]*?width: (?:calc\\()?(\\d+)px`, 'm').exec(css)[1])
  const close = /\(max-width: (\d+)px\) \{ \.rLine \{ gap: (\d+)px; padding-right: (\d+)px; \} \}/.exec(css).slice(1).map(Number)
  const bare = /\(min-width: 400\.1px\) and \(max-width: (\d+)px\) \{ \.rLine \.cPlace \{ display: none; \} \}/.exec(css)
  const room = w => {
    const [gap, right] = w <= close[0] ? close.slice(1) : [8, 14], cells = ['cRadar', 'cTicker', 'cRs', 'cChg', 'cPrice', ...(w <= Number(bare[1]) ? [] : ['cPlace'])]
    return w - 10 - 8 - right - cells.reduce((n, c) => n + wide(c) + gap, 0)
  }
  const need = 56 + 6 + 85 // "Extended", the gap, "One-day move", as Chrome draws them
  expect(Array.from({ length: 220 }, (_, i) => 412 + i).filter(w => room(w) < need)).toEqual([]) // the default board's list is 417 on a 1536 screen
})
it('the words over a list stand over its numbers: both keep the scrollbar\'s width free, the same scrollbar', () => {
  const css = read('focus/board/Board.module.css')
  expect(css).toMatch(/\n\.cols, \.cols \+ \* \{ scrollbar-gutter: stable; \}/)
  expect(css).toMatch(/\n\.cols \{ overflow: hidden; scrollbar-width: thin; \}/) // no gutter without the overflow
  expect(read('focus/FocusScreener.module.css')).toMatch(/\n\.list \{[^}]*overflow-y: auto;[^}]*scrollbar-width: thin;/)
})
it('what floats over the page has a scrollbar of the Screener\'s, not Windows\' white one', () => {
  const own = /scrollbar-color: color-mix\(in srgb, var\(--scr-text\) 28%, transparent\) transparent;/.source
  expect(read('focus/FocusScreener.module.css')).toMatch(new RegExp(`\\n\\.menu, \\.drawerBody \\{ ${own} \\}`))
  expect(read('workspace/Workspace.module.css')).toMatch(new RegExp(`\\n\\.builder \\{ ${own}`))
})
it('in a short list and on a phone, what slides under Save does not show again at its right', () => {
  const css = read('workspace/Widgets.module.css')
  const px = (rule, prop) => Number(new RegExp(`(?:^|[;{ ])${prop}: (-?\\d+)(?:px)?;`).exec(rule)?.[1])
  const block = at => css.slice(css.indexOf(at), css.indexOf('\n}', css.indexOf(at)))
  const short = block('@container screener-results (max-height: 340px) {\n  .bar'), phone = block('@media (max-width: 640px) {\n  .bar, .parts')
  const ends = b => /^ {2}\.ends \{[^}]*\}/m.exec(b)[0]
  // `sticky` stops at the row's padding: Save's own background has to reach over it
  expect(px(ends(short), 'right')).toBe(-px(/^ {2}\.bar \{[^}]*\}/m.exec(short)[0], 'padding-right'))
  for (const b of [short, phone]) expect([px(ends(b), 'padding-right'), px(ends(b), 'margin-right')]).toEqual([-px(ends(b), 'right'), px(ends(b), 'right')])
  expect(px(ends(phone), 'right')).toBeLessThanOrEqual(-8)
})
