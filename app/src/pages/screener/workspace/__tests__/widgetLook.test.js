import { describe, expect, it, test } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { showsIn, inkStyle, lookStyle, textScale } from '../widgetLook'

test('a widget with nothing of its own wears nothing', () => {
  expect(lookStyle(null)).toBeUndefined()
  expect(lookStyle({})).toBeUndefined()
  expect(lookStyle({ fontSize: 11 })).toBeUndefined()
})
test('only what was set is put on: a bigger text size leaves the colours to the page', () => {
  expect(lookStyle({ fontSize: 14 })).toEqual({ '--scr-size': '1.273' })
  expect(textScale({ fontSize: 99 })).toBe(1)
  expect(lookStyle({ upColor: '#00ff00' })).toEqual({ '--success-ink': '#00ff00' })
})
// The page can be light while a widget is dark, and the other way round: each gold is said, never left to the page.
test('ink and gold follow the widget\'s own background, whatever the page wears', () => {
  const pale = lookStyle({ bg: '#e9f1fb' }), dark = lookStyle({ bg: '#101010' })
  expect(pale).toMatchObject({ background: '#e9f1fb', '--scr-text': '#14181d', '--ut-gold': '#7a5c16' })
  expect(dark['--scr-text']).toBe('#e8e8ec')
  expect(dark).toMatchObject({ '--ut-gold': '#dcbb5e', '--warn': '#dcbb5e' })
})
test('the title row gets the ink and not the background', () => {
  const ink = inkStyle({ bgMode: 'gradient', bgGradient: { top: '#e9f1fb', bottom: '#ffffff' } })
  expect(ink['--scr-bright']).toBe('#14181d')
  expect('background' in ink).toBe(false)
  expect(lookStyle({ bgMode: 'gradient', bgGradient: { top: '#e9f1fb', bottom: '#ffffff' } }).background).toContain('linear-gradient')
})

// In a narrow widget the title row gives its gaps to the screen's name, then its + and pop-out buttons (Widgets.module.css).
// That row is the Charts page's own: what the rules ask for by name has to be there by that name.
test('where a narrow widget takes the room for its screen\'s name from is still there', () => {
  const src = f => readFileSync(resolve(globalThis.process.cwd(), 'src/pages', f), 'utf8')
  const css = src('screener/workspace/Widgets.module.css').replace(/\/\*[\s\S]*?\*\//g, '')
  const narrow = css.slice(css.indexOf('@container uctw (max-width: 315px)'), css.indexOf('.head[data-beside]'))
  const asked = new Set([...narrow.matchAll(/\[(data-[\w-]+)(?:='([\w.]+)')?\]/g)].map(([, name, value = '']) => `${name}="${value}"`))
  expect([...asked].sort()).toEqual(['data-guide="widget.addTab"', 'data-guide="widget.controls"', 'data-guide="widget.popOut"', 'data-uct-header=""', 'data-uct-slot=""'])
  for (const hook of asked) expect(src('charts/WidgetHeader.jsx'), hook).toContain(hook)
})

// In the columns panel the name over a column wraps to a second line where there is no room for it, and the row shows one line.
test('a column\'s full name has the row of the columns panel before its short one', () => {
  const css = readFileSync(resolve(globalThis.process.cwd(), 'src/pages/screener/workspace/Table.module.css'), 'utf8')
  const rule = name => new RegExp(`\\n\\.${name} \\{([^}]*)\\}`).exec(css)[1]
  for (const part of ['flex-wrap: wrap;', 'gap: 12px 9px;', 'height: var(--row);', 'overflow: hidden;']) expect(rule('pick')).toContain(part)
  expect(rule('pick label')).toContain('min-height: calc(var(--row) - 6px);')
})

describe('what a list draws beside each stock', () => {
  it('logos, and a trend line where a stock takes one line, until the member says otherwise', () => {
    expect([undefined, { rows: 'line' }, { rows: 'two' }].map(o => [showsIn('logos', o), showsIn('spark', o)])).toEqual([[true, true], [true, true], [true, false]])
    expect(showsIn('hints', {})).toBe(false)
    expect([showsIn('logos', { logos: false }), showsIn('spark', { spark: false }), showsIn('spark', { rows: 'two', spark: true })]).toEqual([false, false, true])
  })
})
