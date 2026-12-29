// METR: loading; a failed read with Retry (never "no history"); a metric still being prepared; the picture, the table and the
// words under it; the day under the pointer and the arrow keys; every control writes back; no hard-coded color; axe.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { SWRConfig } from 'swr'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../../../utils/jsonFetcher', () => ({ default: vi.fn() }))
import jsonFetcher from '../../../utils/jsonFetcher'
import { PanelFreshnessContext, PanelListContext, TerminalPanelContext } from '../../../components/terminal'
import { expectNoAxeViolations } from '../../journal-2-0/a11y/axeHarness'
import { colourLiteralsIn } from '../__tests__/themeScope'
import MetricHistoryPanel from './MetricHistoryPanel'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const httpError = (status) => Object.assign(new Error(`http ${status}`), { status })
const CATALOG = { columns: [{ key: 'rs_rank', begins: '2006-01-03' }, { key: 'pe_ttm', begins: '2006-01-03' }, { key: 'iv_rank', begins: '2030-01-03' }] }
const DATES = ['2030-01-02', '2030-01-03', '2030-01-04', '2030-01-07']
const body = (over = {}) => ({ column: 'rs_rank', span: '5Y', weekly: true, dates: DATES, begins: '2006-01-03', group: null,
  series: [{ symbol: 'ZZA', values: [71, 80, null, 94] }], ...over })
const RS = '/api/screener/history/rs_rank?symbols=ZZA&span=5Y'
const PENDING = Symbol('pending')
let routes
const show = (props = {}, { rerun = vi.fn(), code = 'METR' } = {}) => {
  const panel = <MetricHistoryPanel sym="ZZA" {...props} />
  const view = render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
      <PanelFreshnessContext.Provider value={vi.fn()}>
        <PanelListContext.Provider value={{ open: vi.fn(), run: vi.fn(), rerun, publish: vi.fn(), publishRows: vi.fn() }}>
          {code ? <TerminalPanelContext.Provider value={{ code, density: 'comfortable', inset: true }}>{panel}</TerminalPanelContext.Provider> : panel}
        </PanelListContext.Provider>
      </PanelFreshnessContext.Provider>
    </SWRConfig>,
  )
  return { ...view, rerun }
}
beforeEach(() => {
  routes = { '/api/screener/history': CATALOG, [RS]: body() }
  jsonFetcher.mockReset()
  jsonFetcher.mockImplementation((u) => {
    const hit = routes[u]
    if (hit === PENDING) return new Promise(() => {})
    return hit === undefined || hit instanceof Error ? Promise.reject(hit || httpError(500)) : Promise.resolve(hit)
  })
})
afterEach(cleanup)

describe('states', () => {
  it('loads, then draws', async () => {
    routes[RS] = PENDING
    show()
    expect(await screen.findByText(/Loading RS rank/)).toBeTruthy()
  })
  it('a failed read has a Retry and never says there is no history', async () => {
    routes[RS] = httpError(503)
    show()
    const box = await screen.findByTestId('terminal-metr-error')
    expect(box.textContent).toContain('could not be read')
    routes[RS] = body()
    fireEvent.click(within(box).getByRole('button', { name: 'Retry' }))
    expect(await screen.findByTestId('terminal-metr-picture')).toBeTruthy()
  })
  it('a server without it says so, with no Retry', async () => {
    routes['/api/screener/history'] = httpError(404)
    show()
    expect((await screen.findByTestId('terminal-metr-error')).textContent).toContain('not on this server yet')
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
  })
  it('a metric not indexed yet says it is being prepared, and is not asked for', async () => {
    show({ metric: 'ROE' })
    expect((await screen.findByTestId('terminal-metr-not-ready')).textContent).toContain('Return on equity')
    expect(jsonFetcher.mock.calls.map((c) => c[0]).filter((u) => u.includes('roe'))).toEqual([])
  })
  it('no values in the span is said as that', async () => {
    routes[RS] = body({ series: [{ symbol: 'ZZA', values: [null, null, null, null] }] })
    show()
    expect((await screen.findByTestId('terminal-metr-empty')).textContent).toContain('no history to draw for ZZA')
  })
})

describe('the picture and the numbers', () => {
  it('the table holds the latest, first, highest and lowest with their days', async () => {
    show()
    const cells = within(await screen.findByTestId('terminal-metr-row-ZZA')).getAllByRole('cell').map((c) => c.textContent)
    expect(cells).toEqual(['94Jan 7, 2030', '71Jan 2, 2030', '94Jan 7, 2030', '71Jan 2, 2030'])
    expect(screen.getByTestId('terminal-metr-words').textContent).toContain('One value a week')
  })
  it('the arrow keys walk the days, a gap reads as no value, Escape goes back to the latest', async () => {
    show()
    const plot = await screen.findByTestId('terminal-metr-plot')
    const now = () => within(screen.getByTestId('terminal-metr-row-ZZA')).getAllByRole('cell')[0].textContent
    fireEvent.keyDown(plot, { key: 'ArrowLeft' })
    expect(now()).toBe('no value')
    expect(plot.getAttribute('aria-valuetext')).toBe('Jan 4, 2030: ZZA no value')
    fireEvent.keyDown(plot, { key: 'Home' })
    expect(now()).toBe('71')
    fireEvent.keyDown(plot, { key: 'Escape' })
    expect(now()).toBe('94Jan 7, 2030')
  })
  it('names the group, how many companies it is, and a record that starts late', async () => {
    routes['/api/screener/history/iv_rank?symbols=ZZA&span=1Y&group=industry'] = body({ column: 'iv_rank', span: '1Y', weekly: false, begins: '2030-01-02',
      group: { kind: 'industry', name: 'Semiconductors', companies: 1040, values: [40, 41, 42, 43] } })
    show({ metric: 'IVRANK', span: '1Y', group: 'industry' })
    expect((await screen.findByTestId('terminal-metr-row-group')).textContent).toContain('Semiconductors median')
    const words = screen.getByTestId('terminal-metr-words').textContent
    expect(words).toContain('starts Jan 2, 2030')
    expect(words).toContain('1,040 companies in Semiconductors today')
    expect(words).not.toContain('a week')
  })
  it('says why a stock has no value on some days, with a picture and without one', async () => {
    const why = 'ZZA reports in another currency, so this metric is only held since Jan 4, 2030.'
    routes[`${RS}&group=industry`] = body({ notes: [why], group: { kind: 'industry', name: 'Chips', companies: 12, values: [40, 41, 42, 43] } })
    show({ group: 'industry' })
    expect((await screen.findByTestId('terminal-metr-words')).textContent.trim()).toMatch(new RegExp(`12 companies in Chips today\\. ${why}$`))
    cleanup()
    routes[RS] = body({ notes: [why], series: [{ symbol: 'ZZA', values: [null, null, null, null] }] })
    show()
    expect((await screen.findByTestId('terminal-metr-empty')).textContent).toMatch(new RegExp(`Jan 3, 2006\\. ${why}$`))
  })
  it('a group with no median, and a stock with no values, are both said', async () => {
    routes['/api/screener/history/rs_rank?symbols=ZZA%2CZZB&span=5Y&group=sector'] = body({ series: [{ symbol: 'ZZA', values: [1, 2, 3, 4] }, { symbol: 'ZZB', values: [null, null, null, null] }],
      group: { kind: 'sector', name: null, companies: 0, values: null } })
    show({ group: 'sector', peers: ['ZZB'] })
    expect(await screen.findByText('No history held for ZZB.')).toBeTruthy()
    expect(screen.getByText(/ZZA has no sector on record/)).toBeTruthy()
  })
})

describe('the controls', () => {
  it('each one writes the choice into the command', async () => {
    const { rerun } = show({ peers: ['ZZB'] })
    fireEvent.change(await screen.findByTestId('terminal-metr-metric'), { target: { value: 'pe_ttm' } })
    expect(rerun).toHaveBeenLastCalledWith('ZZA METR PE $ZZB')
    fireEvent.change(screen.getByTestId('terminal-metr-span'), { target: { value: '10Y' } })
    expect(rerun).toHaveBeenLastCalledWith('ZZA METR 10Y $ZZB')
    fireEvent.change(screen.getByTestId('terminal-metr-group'), { target: { value: 'industry' } })
    expect(rerun).toHaveBeenLastCalledWith('ZZA METR INDUSTRY $ZZB')
    fireEvent.click(screen.getByRole('button', { name: 'Stop comparing ZZB' }))
    expect(rerun).toHaveBeenLastCalledWith('ZZA METR')
    fireEvent.change(screen.getByTestId('terminal-metr-add'), { target: { value: 'zzc' } })
    fireEvent.click(screen.getByRole('button', { name: 'Add' }))
    expect(rerun).toHaveBeenLastCalledWith('ZZA METR $ZZB $ZZC')
  })
  it('outside the shell the choice stays in the panel', async () => {
    routes['/api/screener/history/pe_ttm?symbols=ZZA&span=5Y'] = body({ column: 'pe_ttm' })
    show({}, { code: null })
    fireEvent.change(await screen.findByTestId('terminal-metr-metric'), { target: { value: 'pe_ttm' } })
    expect(await screen.findByRole('table', { name: /^P\/E/ })).toBeTruthy()
  })
})

it('no color literal, and no accessibility fault', async () => {
  for (const f of ['MetricHistoryPanel.jsx', 'metricHistory.module.css']) expect(colourLiteralsIn(f, fs.readFileSync(path.join(HERE, f), 'utf8')), f).toEqual([])
  const { container } = show()
  await screen.findByTestId('terminal-metr-picture')
  await expectNoAxeViolations(container)
})
