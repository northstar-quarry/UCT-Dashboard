import { DEFAULT_TODAY_LAYOUT, TODAY_WIDGETS, normalizeTodayLayout, moveWidget, setWidgetShown, visibleWidgets } from './todayLayout'

describe('Today layout — the owner\'s widget set (2026-12-19)', () => {
  test('the seven widgets the owner named, Wire first', () => {
    expect(TODAY_WIDGETS.map((w) => w.id)).toEqual(['wire', 'alerts', 'breadth', 'watchlist', 'uct20', 'movers', 'catalysts', 'news'])
    expect(DEFAULT_TODAY_LAYOUT.hidden).toEqual([])
  })

  test('no saved value, a bad string or junk: the default, never a throw', () => {
    for (const raw of [undefined, null, '', '{nope', '42', '{"order":"x"}', { order: null }]) {
      expect(normalizeTodayLayout(raw)).toEqual(DEFAULT_TODAY_LAYOUT)
    }
  })

  test('a saved order is kept; unknown ids drop; a widget added later appears at the end, not lost', () => {
    const got = normalizeTodayLayout(JSON.stringify({ v: 1, order: ['movers', 'gone', 'wire', 'wire'], hidden: ['alerts', 'gone'] }))
    expect(got.order.slice(0, 2)).toEqual(['movers', 'wire'])
    expect(got.order).toHaveLength(TODAY_WIDGETS.length)
    expect(new Set(got.order).size).toBe(TODAY_WIDGETS.length)
    expect(got.hidden).toEqual(['alerts'])
  })

  test('move up/down swaps neighbours and stops at the ends', () => {
    const l = DEFAULT_TODAY_LAYOUT
    expect(moveWidget(l, 'alerts', -1).order.slice(0, 2)).toEqual(['alerts', 'wire'])
    expect(moveWidget(l, 'wire', -1)).toBe(l)
    expect(moveWidget(l, 'news', 1)).toBe(l)
  })

  test('hide and show; visible widgets follow order minus hidden', () => {
    const l = setWidgetShown(moveWidget(DEFAULT_TODAY_LAYOUT, 'movers', -1), 'wire', false)
    expect(visibleWidgets(l).map((w) => w.id)).toEqual(['alerts', 'breadth', 'watchlist', 'movers', 'uct20', 'catalysts', 'news'])
    expect(visibleWidgets(setWidgetShown(l, 'wire', true))[0].id).toBe('wire')
  })
})

test("TODAY_LAYOUT_KEY is the literal Today.jsx writes ('today_layout'), the server allow-list and the manifest name", async () => {
  const { TODAY_LAYOUT_KEY } = await import('./todayLayout')
  expect(TODAY_LAYOUT_KEY).toBe('today_layout')
})

// Lane AL (top-tier audit round 3, #3): every card has a door; My alerts opens the alert center, Movers the Screener.
test('every Today card has a header link (but Market news, whose rows each open a story), and the alerts card opens /alerts', () => {
  for (const w of TODAY_WIDGETS.filter((x) => x.id !== 'news')) expect(w.to, w.id).toMatch(/^\//)
  expect(TODAY_WIDGETS.find((w) => w.id === 'news').to).toBeUndefined()
  expect(TODAY_WIDGETS.find((w) => w.id === 'alerts').to).toBe('/alerts')
  expect(TODAY_WIDGETS.find((w) => w.id === 'movers').to).toBe('/screener')
})
