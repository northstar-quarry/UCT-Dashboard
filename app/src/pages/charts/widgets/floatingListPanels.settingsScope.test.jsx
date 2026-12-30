// The two floating list windows (View Holdings, Custom-Period Sort) are the board's own widgets in the board's own frame
// (FloatingListWindow): linked to the chart they were opened on, wearing its look, and keeping what is changed in them.
//
// ⭐ POLICY A (owner ruling 2026-11-02): a window owns no persisted store, so a ⚙ edit made in one is scoped to THAT
// window for the session and never written to the member's GLOBAL watchlist_settings.
//
// The table is stubbed to its seams (`settingsOverride` in, `onSettingsPersist` out, `color`); WidgetHost, WidgetBody,
// WatchlistWidget and PeriodSortWidget are the real ones.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, act, cleanup, screen, fireEvent, waitFor } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

const H = vi.hoisted(() => ({ setPref: null, prefs: {}, seen: [] }))
vi.mock('../../../hooks/usePreferences', async (importOriginal) => {
  const real = await importOriginal()
  return { ...real, default: () => ({ prefs: H.prefs, setPref: H.setPref, setPrefMerged: H.setPref, loading: false }) }
})
vi.mock('../useExtraGroupsEnabled', () => ({ default: () => false }))
vi.mock('./EtfHoldingsResults', () => ({ default: (p) => { H.seen.push(p); return <div>holdings of {p.sym}</div> } }))
vi.mock('./PeriodSortResults', () => ({ default: (p) => { H.seen.push(p); return <div>sort</div> } }))

const { default: EtfHoldingsPanel } = await import('./EtfHoldingsPanel')
const { default: PeriodSortPanel } = await import('../PeriodSortPanel')
const { publishChartLink } = await import('../chartLink')
const { chartLookTheme } = await import('../matchChartLook')
const { WorkspaceContext } = await import('../WorkspaceContext')
const { frozenWorkspaceValue } = await import('../../journal-2-0/components/notebook/frozenWorkspace')

const TEMPLATE = { bg: '#111111', upColor: '#00aa00', fontSize: 13 }
const look = (bg) => chartLookTheme({ background: bg, candles: { upColor: '#12b886', downColor: '#e8665a' } })
const onBoard = (el) => <MemoryRouter><WorkspaceContext.Provider value={frozenWorkspaceValue({ symbol: 'XLK' })}>{el}</WorkspaceContext.Provider></MemoryRouter>
const last = () => H.seen.at(-1)
const opened = async (el) => { const r = render(onBoard(el)); await waitFor(() => expect(H.seen.length).toBeGreaterThan(0)); return r }
let unpublish = []
const publish = (id, link) => act(() => { unpublish.push(publishChartLink(id, link)) })

beforeEach(() => {
  H.setPref = vi.fn()
  H.prefs = { watchlist_settings: JSON.stringify(TEMPLATE) }
  H.seen.length = 0
})
afterEach(() => { cleanup(); for (const u of unpublish) u(); unpublish = [] })

const CASES = [
  ['View Holdings', (link) => <EtfHoldingsPanel sym="XLK" link={link} onClose={() => {}} />],
  ['Custom-Period Sort', (link) => { if (link) publish('c1', link); return <PeriodSortPanel start={20260101} end={20260201} chartId="c1" onClose={() => {}} /> }],
]

describe.each(CASES)('%s window', (_name, el) => {
  it('opens in the board\'s UCT frame, on the chart\'s group and in its look, with the member\'s own template under it', async () => {
    const { container } = await opened(el({ group: 'C', look: look('#eaf3fb') }))
    expect(container.ownerDocument.querySelectorAll('.uct-frame [data-uct-header]')).toHaveLength(1)
    expect(last().color).toBe('C')
    expect(last().settingsOverride).toMatchObject({ bg: '#eaf3fb', fontSize: 13 })
  })

  it('an edit made in it stays in it: kept over the chart\'s look, never written to a preference', async () => {
    await opened(el({ group: 'A', look: look('#eaf3fb') }))
    expect(typeof last().onSettingsPersist, 'no sink: Watchlists would write the global settings').toBe('function')
    act(() => last().onSettingsPersist({ ...last().settingsOverride, bg: '#222222' }))
    expect(last().settingsOverride.bg).toBe('#222222')
    expect(H.setPref).not.toHaveBeenCalled()
  })

  it('a not-linked chart still drives it, by that chart\'s own key; a color picked on the dot takes over', async () => {
    await opened(el({ group: 'N:w1', look: look('#101010') }))
    expect(last().color).toBe('N:w1')
    fireEvent.click(screen.getByRole('button', { name: /Linked to the chart it was opened on/ }))
    expect(last().color).toBe('A')
  })

  it('drags by its title bar, wherever on the bar it is grabbed', async () => {
    await opened(el({ group: 'A', look: look('#101010') }))
    const bar = document.querySelector('[data-uct-header]')
    const panel = document.querySelector('.uct-frame').parentElement.parentElement
    const x = parseInt(panel.style.left, 10)
    // the widget's own title is portaled into this slot: React would send its events past the bar
    fireEvent.pointerDown(bar.querySelector('[data-uct-slot]') || bar, { clientX: 100, clientY: 10, button: 0 })
    fireEvent.pointerMove(window, { clientX: 140, clientY: 10 })
    fireEvent.pointerUp(window)
    expect(parseInt(panel.style.left, 10)).toBe(x + 40)
  })
})

describe('the sort window follows the chart it was opened on', () => {
  it('its group and its look, live; and stays as it was when that chart goes', async () => {
    publish('c1', { group: 'B', look: look('#101010') })
    await opened(<PeriodSortPanel start={20260101} end={20260201} chartId="c1" onClose={() => {}} />)
    publish('c1', { group: 'D', look: look('#fafafa') })
    expect([last().color, last().settingsOverride.bg]).toEqual(['D', '#fafafa'])
    act(() => { for (const u of unpublish) u() })
    expect([last().color, last().settingsOverride.bg]).toEqual(['D', '#fafafa'])
  })
  it('docked, it takes its color and its look along', async () => {
    const onDock = vi.fn()
    publish('c1', { group: 'B', look: look('#fafafa') })
    await opened(<PeriodSortPanel start={20260101} end={20260201} chartId="c1" onDock={onDock} onClose={() => {}} />)
    fireEvent.click(screen.getByRole('button', { name: /^Dock/ }))
    expect(onDock).toHaveBeenCalledWith('B', { settings: expect.objectContaining({ bg: '#fafafa' }) })
  })
})
