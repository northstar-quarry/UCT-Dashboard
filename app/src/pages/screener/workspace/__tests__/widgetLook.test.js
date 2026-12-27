import { describe, expect, it, test } from 'vitest'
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

describe('what a list draws beside each stock', () => {
  it('logos, and a trend line where a stock takes one line, until the member says otherwise', () => {
    expect([undefined, { rows: 'line' }, { rows: 'two' }].map(o => [showsIn('logos', o), showsIn('spark', o)])).toEqual([[true, true], [true, true], [true, false]])
    expect(showsIn('hints', {})).toBe(false)
    expect([showsIn('logos', { logos: false }), showsIn('spark', { spark: false }), showsIn('spark', { rows: 'two', spark: true })]).toEqual([false, false, true])
  })
})
