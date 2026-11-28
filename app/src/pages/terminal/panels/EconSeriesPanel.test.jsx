// ECOS: loading; the switched-off server (the catalog's 404) said plainly, no Retry; a failed read with Retry (never
// "no data"); a series with nothing published is that series, not the feature; the picker by category, the headline
// through the econ grammar, the line broken at a missing period, the agency's notice marked for sharing; picking a
// series or a span writes back; no hard-coded color; axe.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import { SWRConfig } from 'swr'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

vi.mock('../../../utils/jsonFetcher', () => ({ default: vi.fn() }))
import jsonFetcher from '../../../utils/jsonFetcher'
import { PanelFreshnessContext, PanelListContext, TerminalPanelContext } from '../../../components/terminal'
import EconSeriesPanel from './EconSeriesPanel'
import { ECOS_CATALOG_URL, ECOS_SOURCE } from './econSeriesModel'
import { colourLiteralsIn } from '../__tests__/themeScope'
import { expectNoAxeViolations } from '../../journal-2-0/a11y/axeHarness'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const NOW = Date.UTC(2031, 2, 3, 15, 0)
const httpError = (status) => Object.assign(new Error(`http ${status}`), { status })
const META = (sym, over = {}) => ({ symbol: sym, name: `${sym} name`, short_name: `${sym} short`, category: 'Employment & Labor', frequency: 'M',
  units: { display: 'percent', fmt: 'pct1', scale: 1 }, source: { agency: 'U.S. Bureau of Labor Statistics', attribution_key: 'bls', official_url: 'https://www.bls.gov/' },
  derivation: null, history_start: '1948-01', ...over })
const CATALOG = { series: [META('USUNRATE'), META('USCPIYOY', { category: 'Inflation & Prices', short_name: 'CPI, year over year' })],
  attributions: { bls: { agency: 'U.S. Bureau of Labor Statistics', text: 'Source: BLS, {data_name}.' } } }
const pt = (t, v, ps, pe) => [t, v, ps, pe, null]
const SERIES = (sym = 'USCPIYOY') => ({ symbol: sym, meta: META(sym), columns: ['t', 'v', 'ps', 'pe', 'pit'], currentness: null, points: [
  pt(1900000000, 3.1, '2030-01-01', '2030-01-31'), pt(1902000000, null, '2030-02-01', '2030-02-28'),
  pt(1904000000, 3.3, '2030-03-01', '2030-03-31'), pt(1906000000, 2.9, '2030-04-01', '2030-04-30')] })
const CPI10 = '/api/econ/series/USCPIYOY?start=2021-03-03'
const PENDING = Symbol('pending')
function serve(routes) {
  jsonFetcher.mockImplementation((u) => {
    const hit = routes[u]
    if (hit === undefined) return Promise.reject(httpError(500))
    if (hit === PENDING) return new Promise(() => {})
    return hit instanceof Error ? Promise.reject(hit) : Promise.resolve(hit)
  })
}
function renderPanel(props = {}, { code = null, rerun = vi.fn(), setFreshness = vi.fn() } = {}) {
  const panel = <EconSeriesPanel {...props} />
  const view = render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
      <PanelFreshnessContext.Provider value={setFreshness}>
        <PanelListContext.Provider value={{ open: vi.fn(), run: vi.fn(), rerun, publish: vi.fn(), publishRows: vi.fn() }}>
          {code ? <TerminalPanelContext.Provider value={{ code, density: 'comfortable', inset: true }}>{panel}</TerminalPanelContext.Provider> : panel}
        </PanelListContext.Provider>
      </PanelFreshnessContext.Provider>
    </SWRConfig>,
  )
  return { container: view.container, rerun, setFreshness }
}

beforeEach(() => { jsonFetcher.mockReset(); vi.spyOn(Date, 'now').mockReturnValue(NOW) })
afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('ECOS states', () => {
  it('a loading skeleton while the list is read', () => {
    serve({ [ECOS_CATALOG_URL]: PENDING })
    renderPanel()
    expect(screen.getByTestId('terminal-ecos-loading')).toBeTruthy()
  })

  it('switched off for this server: said plainly, no Retry, no chart', async () => {
    serve({ [ECOS_CATALOG_URL]: httpError(404) })
    renderPanel()
    const off = await screen.findByTestId('terminal-ecos-error')
    expect(off.textContent).toContain('switched off for this server')
    expect(off.textContent).toContain('Nothing is wrong with your account')
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
    expect(screen.getByTestId('terminal-ecos').dataset.state).toBe('off')
  })

  it('a failed read is an error with Retry, never "no data"', async () => {
    serve({ [ECOS_CATALOG_URL]: CATALOG })
    renderPanel()
    const err = await screen.findByTestId('terminal-ecos-series-error')
    expect(err.textContent).toContain('could not be read just now')
    serve({ [ECOS_CATALOG_URL]: CATALOG, [CPI10]: SERIES() })
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByTestId('terminal-ecos-headline')).toBeTruthy()
  })

  it('a series with nothing published is that series, not the feature', async () => {
    serve({ [ECOS_CATALOG_URL]: CATALOG, [CPI10]: httpError(404) })
    renderPanel()
    expect((await screen.findByTestId('terminal-ecos-series-error')).textContent).toContain('This series has nothing published here')
    expect(screen.getByTestId('terminal-ecos-picker')).toBeTruthy()
  })
})

describe('ECOS charts a series', () => {
  it('the latest value, the line broken at a missing period, the next release, the notice marked for sharing', async () => {
    serve({ [ECOS_CATALOG_URL]: CATALOG, [CPI10]: SERIES() })
    const { setFreshness } = renderPanel()
    expect((await screen.findByTestId('terminal-ecos-headline')).textContent).toContain('2.9%')
    expect(screen.getByTestId('terminal-ecos-line').querySelector('path').getAttribute('d').match(/M/g)).toHaveLength(2)
    expect(screen.getByTestId('terminal-ecos-line-words').textContent).toContain('1 period has no value')
    expect(screen.getByTestId('terminal-ecos-next').textContent).toContain('not held here')
    const credit = screen.getByTestId('terminal-ecos-credit')
    expect(credit.textContent).toBe('Source: BLS, USCPIYOY name.')
    expect(credit.hasAttribute('data-share-notice')).toBe(true)
    expect(screen.getByTestId('terminal-ecos-count').textContent).toContain('2 series published')
    expect(setFreshness).toHaveBeenLastCalledWith(expect.objectContaining({ source: ECOS_SOURCE }))
  })

  it('the picker groups by category; picking a series or a span writes it back', async () => {
    serve({ [ECOS_CATALOG_URL]: CATALOG, [CPI10]: SERIES() })
    const { rerun } = renderPanel({}, { code: 'ECOS' })
    await screen.findByTestId('terminal-ecos-headline')
    const pick = screen.getByTestId('terminal-ecos-series')
    expect([...pick.querySelectorAll('optgroup')].map((g) => g.label)).toEqual(['Employment & Labor', 'Inflation & Prices'])
    fireEvent.change(pick, { target: { value: 'USUNRATE' } })
    expect(rerun).toHaveBeenLastCalledWith('ECOS USUNRATE')
    fireEvent.change(screen.getByTestId('terminal-ecos-span'), { target: { value: '20Y' } })
    expect(rerun).toHaveBeenLastCalledWith('ECOS 20Y')
  })

  it('outside the shell the pick switches in place', async () => {
    serve({ [ECOS_CATALOG_URL]: CATALOG, [CPI10]: SERIES(), '/api/econ/series/USUNRATE?start=2021-03-03': SERIES('USUNRATE') })
    renderPanel()
    await screen.findByTestId('terminal-ecos-headline')
    fireEvent.change(screen.getByTestId('terminal-ecos-series'), { target: { value: 'USUNRATE' } })
    expect((await screen.findByTestId('terminal-ecos-measure')).textContent).toContain('USUNRATE short')
  })
})

describe('ECOS follows the member\'s theme and is accessible', () => {
  it('no hard-coded color', () => {
    for (const f of ['EconSeriesPanel.jsx', 'econSeriesModel.js']) {
      const text = fs.readFileSync(path.join(HERE, f), 'utf8')
      expect(colourLiteralsIn(`pages/terminal/panels/${f}`, text).map((h) => h.lit), f).toEqual([])
    }
  })

  it('axe: drawn, switched off', async () => {
    serve({ [ECOS_CATALOG_URL]: CATALOG, [CPI10]: SERIES() })
    const ok = renderPanel()
    await screen.findByTestId('terminal-ecos-headline')
    await expectNoAxeViolations(ok.container)
    cleanup()
    serve({ [ECOS_CATALOG_URL]: httpError(404) })
    const off = renderPanel()
    await screen.findByTestId('terminal-ecos-error')
    await expectNoAxeViolations(off.container)
  })
})
