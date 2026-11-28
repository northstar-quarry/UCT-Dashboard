// NHNL: loading; today's session drawn (highs, lows, net, two lines, provisional said); no samples yet today falls
// back to the last session and says so; every day empty is an answer; a failed read is an error with Retry (never
// "no highs"); the plan is locked; lows missing from the answer are said; no hard-coded color; axe.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import { SWRConfig } from 'swr'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

vi.mock('../../../utils/jsonFetcher', () => ({ default: vi.fn() }))
import jsonFetcher from '../../../utils/jsonFetcher'
import { PanelFreshnessContext } from '../../../components/terminal'
import NewHighsLowsPanel from './NewHighsLowsPanel'
import { NHNL_SOURCE, nhnlUrl } from './nhnlModel'
import { colourLiteralsIn } from '../__tests__/themeScope'
import { expectNoAxeViolations } from '../../journal-2-0/a11y/axeHarness'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const NOW = Date.UTC(2031, 2, 3, 15, 0)                    // Monday 2031-03-03, 10:00 AM ET
const T0 = Date.UTC(2031, 2, 3, 14, 31) / 1000
const httpError = (status) => Object.assign(new Error(`http ${status}`), { status })
const EMPTY = (date) => ({ ok: false, date, path: {}, open: {} })
const DAY = (date, path = { new_52w_highs: [[T0, 40], [T0 + 600, 62], [T0 + 1200, 55]], new_52w_lows: [[T0, 12], [T0 + 600, 9], [T0 + 1200, 14]] }) => ({ ok: true, date, path, open: {} })
const PENDING = Symbol('pending')
function serve(routes) {
  jsonFetcher.mockImplementation((u) => {
    const hit = routes[u]
    if (hit === undefined) return Promise.reject(httpError(500))
    if (hit === PENDING) return new Promise(() => {})
    return hit instanceof Error ? Promise.reject(hit) : Promise.resolve(hit)
  })
}
function renderPanel(setFreshness = vi.fn()) {
  const view = render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0, shouldRetryOnError: false }}>
      <PanelFreshnessContext.Provider value={setFreshness}><NewHighsLowsPanel /></PanelFreshnessContext.Provider>
    </SWRConfig>,
  )
  return { container: view.container, setFreshness }
}
const asked = () => [...new Set(jsonFetcher.mock.calls.map(([u]) => u))]

beforeEach(() => { jsonFetcher.mockReset(); vi.spyOn(Date, 'now').mockReturnValue(NOW) })
afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('NHNL states', () => {
  it('a loading skeleton, and only today is asked first', () => {
    serve({ [nhnlUrl('2031-03-03')]: PENDING })
    renderPanel()
    expect(screen.getByTestId('terminal-nhnl-loading')).toBeTruthy()
    expect(asked()).toEqual([nhnlUrl('2031-03-03')])
  })

  it("today's session: the counts now, their peaks, highs minus lows, two lines, provisional said", async () => {
    serve({ [nhnlUrl('2031-03-03')]: DAY('2031-03-03') })
    const { setFreshness } = renderPanel()
    expect((await screen.findByTestId('terminal-nhnl-day')).textContent).toContain('Today, Mar 3, 2031: 3 samples so far, the newest at 9:51 AM ET')
    expect(screen.getByTestId('terminal-nhnl-highs').textContent).toContain('55')
    expect(screen.getByTestId('terminal-nhnl-highs').textContent).toContain('peak 62 at 9:41 AM')
    expect(screen.getByTestId('terminal-nhnl-lows').textContent).toContain('14')
    expect(screen.getByTestId('terminal-nhnl-net').textContent).toContain('+41')
    expect(screen.getByTestId('terminal-nhnl-line').querySelectorAll('path')).toHaveLength(2)
    expect(screen.getByTestId('terminal-nhnl-footer').textContent).toContain('provisional')
    expect(setFreshness).toHaveBeenLastCalledWith(expect.objectContaining({ source: NHNL_SOURCE }))
  })

  it('no samples yet today: the last session held, said as such', async () => {
    serve({ [nhnlUrl('2031-03-03')]: EMPTY('2031-03-03'), [nhnlUrl('2031-02-28')]: DAY('2031-02-28') })
    renderPanel()
    const day = await screen.findByTestId('terminal-nhnl-day')
    expect(day.textContent).toContain('Feb 28, 2031, the last session held (no samples yet for 2031-03-03)')
    expect(asked()).toEqual([nhnlUrl('2031-03-03'), nhnlUrl('2031-02-28')])
  })

  it('every weekday empty is an answer, not a failure', async () => {
    serve(Object.fromEntries(['2031-03-03', '2031-02-28', '2031-02-27', '2031-02-26', '2031-02-25'].map((d) => [nhnlUrl(d), EMPTY(d)])))
    renderPanel()
    expect((await screen.findByTestId('terminal-nhnl-none')).textContent).toContain('No session counts are held')
  })

  it('a failed read is an error with Retry, never "no new highs"', async () => {
    serve({})
    renderPanel()
    const err = await screen.findByTestId('terminal-nhnl-error')
    expect(err.textContent).toContain('could not be read just now')
    expect(screen.queryByTestId('terminal-nhnl-none')).toBeNull()
    serve({ [nhnlUrl('2031-03-03')]: DAY('2031-03-03') })
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByTestId('terminal-nhnl-counts')).toBeTruthy()
  })

  it('no paid plan is locked, without Retry', async () => {
    serve({ [nhnlUrl('2031-03-03')]: httpError(402) })
    renderPanel()
    expect((await screen.findByTestId('terminal-nhnl-error')).textContent).toContain('need a paid plan')
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
  })

  it('lows missing from the answer are said, and only the highs are drawn', async () => {
    serve({ [nhnlUrl('2031-03-03')]: DAY('2031-03-03', { new_52w_highs: [[T0, 40], [T0 + 600, 62]] }) })
    renderPanel()
    expect((await screen.findByTestId('terminal-nhnl-lows-missing')).textContent).toContain('never drawn as zero')
    expect(screen.getByTestId('terminal-nhnl-lows').textContent).toContain('n/a')
    expect(screen.getByTestId('terminal-nhnl-net').textContent).toContain('n/a')
  })
})

describe('NHNL follows the member\'s theme and is accessible', () => {
  it('no hard-coded color', () => {
    for (const f of ['NewHighsLowsPanel.jsx', 'nhnlModel.js']) {
      const text = fs.readFileSync(path.join(HERE, f), 'utf8')
      expect(colourLiteralsIn(`pages/terminal/panels/${f}`, text).map((h) => h.lit), f).toEqual([])
    }
  })

  it('axe: drawn and failed', async () => {
    serve({ [nhnlUrl('2031-03-03')]: DAY('2031-03-03') })
    const ok = renderPanel()
    await screen.findByTestId('terminal-nhnl-counts')
    await expectNoAxeViolations(ok.container)
    cleanup()
    serve({})
    const failed = renderPanel()
    await screen.findByTestId('terminal-nhnl-error')
    await expectNoAxeViolations(failed.container)
  })
})
