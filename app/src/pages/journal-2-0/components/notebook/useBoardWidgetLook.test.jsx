// A widget in a note wears the member's own widget look, live, never the copy stamped at capture (owner go 2026-12-22).
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render } from '@testing-library/react'

const got = vi.hoisted(() => ({}))
const board = vi.hoisted(() => ({ prefs: {} }))
vi.mock('../../../../hooks/usePreferences', async (orig) => ({ ...(await orig()), default: () => ({ prefs: board.prefs, setPref: () => {} }) }))
vi.mock('../../../charts/widgets/NewsWidget', () => ({ default: (p) => { got.news = p; return null } }))
vi.mock('../../../charts/widgets/CalendarWidget', () => ({ default: (p) => { got.calendar = p; return null } }))
vi.mock('../../../charts/widgets/AlertsWidget', () => ({ default: (p) => { got.alerts = p; return null } }))
vi.mock('../../../charts/widgets/IndexesWidget', () => ({ default: (p) => { got.indexes = p; return null } }))
vi.mock('../../../charts/widgets/MarketContextWidget', () => ({ default: (p) => { got.marketcontext = p; return null } }))
vi.mock('../../../charts/widgets/BreadthWidget', () => ({ default: (p) => { got.breadth = p; return null } }))
vi.mock('../../../charts/widgets/FundamentalsWidget', () => ({ default: (p) => { got.fundamentals = p; return null } }))

import { boardWidgetLook, themesLook } from './useBoardWidgetLook'
import NewsEmbed from './NewsEmbed'
import CalendarEmbed from './CalendarEmbed'
import AlertsEmbed from './AlertsEmbed'
import IndexesEmbed from './IndexesEmbed'
import MarketContextEmbed from './MarketContextEmbed'
import BreadthEmbed from './BreadthEmbed'
import FundamentalsEmbed from './FundamentalsEmbed'

const STAMP = { bg: '#5a1020' }
const LOOK = { bg: '#101820' }
const attrs = (widgetId) => ({ widgetId, params: { symbol: 'NVDA', settings: STAMP }, capturedAt: '2026-12-01T15:00:00Z' })
beforeEach(() => { for (const k of Object.keys(got)) delete got[k] })

describe('boardWidgetLook', () => {
  it('finds the first widget, or widget tab, of the kind that has a look', () => {
    const l = { widgets: [{ type: 'news', opts: {} }, { type: 'chart', opts: { settings: { a: 1 } }, wtabs: [{ id: 't', type: 'news', opts: { settings: LOOK } }] }] }
    expect(boardWidgetLook(JSON.stringify(l), 'news')).toEqual(LOOK)
    expect(boardWidgetLook(l, 'alerts')).toBeNull()
    expect(boardWidgetLook('{bad', 'news')).toBeNull()
  })
})

describe('themesLook', () => {
  it('counts only under the site theme it was saved under, and its symbol colour is the text colour', () => {
    const s = { bg: '#fcf3cf', symColor: '#1f2328', _appTheme: 'oled' }
    expect(themesLook(JSON.stringify(s), 'oled').textColor).toBe('#1f2328')
    expect(themesLook(s, 'light')).toBeNull()
    expect(themesLook(null, 'oled')).toBeNull()
    expect(themesLook('{bad', 'oled')).toBeNull()
  })
})

describe('a widget in a note', () => {
  it.each([['news', NewsEmbed], ['calendar', CalendarEmbed], ['alerts', AlertsEmbed], ['indexes', IndexesEmbed], ['marketcontext', MarketContextEmbed]])('%s follows the board, and falls back to the widget\'s own default', (kind, Embed) => {
    board.prefs = { charts_workspace_layout: { widgets: [{ id: 'w', type: kind, opts: { settings: LOOK } }] } }
    render(<Embed attrs={attrs(kind)} />)
    expect(got[kind].opts.settings).toEqual(LOOK)
    board.prefs = {}
    render(<Embed attrs={attrs(kind)} />)
    expect(got[kind].opts.settings).toBeNull()
  })

  it.each([['breadth', BreadthEmbed], ['fundamentals', FundamentalsEmbed]])('%s is handed no stamped look, so it reads the member\'s own preference', (kind, Embed) => {
    render(<Embed attrs={attrs(kind)} />)
    expect(got[kind].frozen).toBeTruthy()
    expect(got[kind].frozen.settings).toBeUndefined()
  })
})
