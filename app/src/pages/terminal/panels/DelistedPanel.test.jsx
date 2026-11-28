// DLST: loading; a failed read with Retry (never an empty list); the plan locked; the list newest delisting first,
// sorted by a header click (kept in the view), searched (kept in the view), cut to 100 rows with "Show more"; a
// symbol loads through the kit; one name delisted / not delisted; no hard-coded color; axe.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, within } from '@testing-library/react'
import { SWRConfig } from 'swr'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

vi.mock('../../../utils/jsonFetcher', () => ({ default: vi.fn() }))
import jsonFetcher from '../../../utils/jsonFetcher'
import { PanelFreshnessContext, PanelListContext } from '../../../components/terminal'
import DelistedPanel from './DelistedPanel'
import { DLST_LIST_URL, DLST_SOURCE } from './delistedModel'
import { colourLiteralsIn } from '../__tests__/themeScope'
import { expectNoAxeViolations } from '../../journal-2-0/a11y/axeHarness'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const httpError = (status) => Object.assign(new Error(`http ${status}`), { status })
const E = (ticker, date, over = {}) => ({ ticker, provider_symbol: ticker, name: `${ticker} Holdings`, sector: 'Industrials', industry: 'Mills', delisted_date: date, ...over })
const LIST = { count: 3, results: [E('QQZA', '2019-10-07'), E('QQZB-OLD', '2008-05-30', { provider_symbol: 'QQZB', name: 'Bramble Bank', sector: 'Financial Services', reason: 'Acquired' }), E('QQZC', '2024-01-12')] }
const BIG = { count: 250, results: Array.from({ length: 250 }, (_, i) => E(`QZ${String(i).padStart(3, '0')}`, `2010-01-${String((i % 28) + 1).padStart(2, '0')}`)) }
const PENDING = Symbol('pending')
function serve(routes) {
  jsonFetcher.mockImplementation((u) => {
    const hit = routes[u]
    if (hit === undefined) return Promise.reject(httpError(500))
    if (hit === PENDING) return new Promise(() => {})
    return hit instanceof Error ? Promise.reject(hit) : Promise.resolve(hit)
  })
}
function renderPanel(props = {}, run = vi.fn()) {
  const view = render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
      <PanelFreshnessContext.Provider value={vi.fn()}>
        <PanelListContext.Provider value={{ open: vi.fn(), run, rerun: vi.fn(), publish: vi.fn(), publishRows: vi.fn() }}>
          <DelistedPanel {...props} />
        </PanelListContext.Provider>
      </PanelFreshnessContext.Provider>
    </SWRConfig>,
  )
  return { container: view.container, run }
}
const keys = () => screen.getAllByTestId('terminal-dlst-row').map((r) => r.dataset.key)

beforeEach(() => { jsonFetcher.mockReset() })
afterEach(cleanup)

describe('DLST states', () => {
  it('loading, then a failed read is an error with Retry, never an empty list', async () => {
    serve({ [DLST_LIST_URL]: PENDING })
    renderPanel()
    expect(screen.getByTestId('terminal-dlst-loading')).toBeTruthy()
    cleanup()
    serve({})
    renderPanel()
    const err = await screen.findByTestId('terminal-dlst-error')
    expect(err.textContent).toContain('could not be read just now')
    expect(screen.queryByTestId('terminal-dlst-none')).toBeNull()
    serve({ [DLST_LIST_URL]: LIST })
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByTestId('terminal-dlst-table')).toBeTruthy()
  })

  it('no paid plan is locked; an empty registry is an answer', async () => {
    serve({ [DLST_LIST_URL]: httpError(402) })
    renderPanel()
    expect((await screen.findByTestId('terminal-dlst-error')).textContent).toContain('needs a paid plan')
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
    cleanup()
    serve({ [DLST_LIST_URL]: { count: 0, results: [] } })
    renderPanel()
    expect(await screen.findByTestId('terminal-dlst-none')).toBeTruthy()
  })
})

describe('DLST the list', () => {
  it('newest delisting first; a header click sorts; a reused symbol says what it traded as; a symbol loads its board', async () => {
    serve({ [DLST_LIST_URL]: LIST })
    const { run } = renderPanel()
    await screen.findByTestId('terminal-dlst-table')
    expect(keys()).toEqual(['QQZC', 'QQZA', 'QQZB-OLD'])
    expect(screen.getByTestId('terminal-dlst-count').textContent).toBe('3 delisted names')
    fireEvent.click(screen.getByTestId('terminal-dlst-head-sort-stock'))
    expect(keys()).toEqual(['QQZA', 'QQZB-OLD', 'QQZC'])
    const row = screen.getAllByTestId('terminal-dlst-row')[1]
    expect(row.textContent).toContain('traded as QQZB')
    fireEvent.click(within(row).getByTestId('panel-symbol-QQZB-OLD'))
    expect(run).toHaveBeenCalledWith('$QQZB-OLD')
    expect(screen.getByTestId('terminal-dlst-method').textContent).toContain(DLST_SOURCE)
  })

  it('the search narrows by symbol or words, and says when nothing matches', async () => {
    serve({ [DLST_LIST_URL]: LIST })
    renderPanel()
    const box = await screen.findByTestId('terminal-dlst-search')
    fireEvent.change(box, { target: { value: 'bank' } })
    expect(keys()).toEqual(['QQZB-OLD'])
    expect(screen.getByTestId('terminal-dlst-count').textContent).toBe('1 of 3 delisted names match "bank"')
    fireEvent.change(box, { target: { value: 'zzzz' } })
    expect(screen.getByTestId('terminal-dlst-no-match').textContent).toContain('No delisted name matches "zzzz"')
  })

  it('100 rows at a time, with Show more', async () => {
    serve({ [DLST_LIST_URL]: BIG })
    renderPanel()
    await screen.findByTestId('terminal-dlst-table')
    expect(keys()).toHaveLength(100)
    expect(screen.getByTestId('terminal-dlst-more').textContent).toContain('Showing the first 100 of 250')
    fireEvent.click(screen.getByTestId('terminal-dlst-more-btn'))
    expect(keys()).toHaveLength(200)
  })

  it('a server count above the rows sent is said', async () => {
    serve({ [DLST_LIST_URL]: { ...LIST, count: 9 } })
    renderPanel()
    expect((await screen.findByTestId('terminal-dlst-cut')).textContent).toContain('holds 9 names and sent 3')
  })
})

describe('DLST one name', () => {
  it('a delisted name, and one that is not', async () => {
    serve({ '/api/delisted/QQZB-OLD': { ...LIST.results[1], delisted: true } })
    renderPanel({ sym: 'QQZB-OLD' })
    expect((await screen.findByTestId('terminal-dlst-one-date')).textContent).toBe('Delisted May 30, 2008.')
    expect(screen.getByTestId('terminal-dlst-one-traded').textContent).toContain('It traded as QQZB')
    expect(screen.getByTestId('terminal-dlst-one-reason').textContent).toBe('What happened: Acquired.')
    cleanup()
    serve({ '/api/delisted/QQZD': { ticker: 'QQZD', delisted: false } })
    renderPanel({ sym: 'QQZD' })
    expect((await screen.findByTestId('terminal-dlst-listed')).textContent).toContain('QQZD is not on the delisted list')
  })
})

describe('DLST follows the member\'s theme and is accessible', () => {
  it('no hard-coded color', () => {
    for (const f of ['DelistedPanel.jsx', 'delistedModel.js']) {
      const text = fs.readFileSync(path.join(HERE, f), 'utf8')
      expect(colourLiteralsIn(`pages/terminal/panels/${f}`, text).map((h) => h.lit), f).toEqual([])
    }
  })

  it('axe: the list, one name, failed', async () => {
    serve({ [DLST_LIST_URL]: LIST })
    const ok = renderPanel()
    await screen.findByTestId('terminal-dlst-table')
    await expectNoAxeViolations(ok.container)
    cleanup()
    serve({ '/api/delisted/QQZA': { ...LIST.results[0], delisted: true } })
    const one = renderPanel({ sym: 'QQZA' })
    await screen.findByTestId('terminal-dlst-one')
    await expectNoAxeViolations(one.container)
    cleanup()
    serve({})
    const failed = renderPanel()
    await screen.findByTestId('terminal-dlst-error')
    await expectNoAxeViolations(failed.container)
  })
})
