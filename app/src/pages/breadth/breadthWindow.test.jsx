import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it, expect, vi } from 'vitest'
import { Parser } from 'acorn'
import jsx from 'acorn-jsx'
import { render as rtlRender, screen, fireEvent, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'

// The page reads `?tab=` and the retired Views link through React Router's
// `useSearchParams`, so it needs a router in the tree. MemoryRouter
// keeps the shell hermetic — no real URL is touched.
const render = (ui) => rtlRender(<MemoryRouter>{ui}</MemoryRouter>)

// ── the page's outside world, stubbed at the door ───────────────────────────
// Everything here is a dependency of the SHELL, not of the pills. The pill
// derivation is the thing under test; these exist so it can be reached.
vi.mock('echarts-for-react', () => ({ default: () => <div data-testid="echart" /> }))
vi.mock('../positioning/PositioningTab', () => ({ default: () => <div /> }))
vi.mock('../BreadthCharts', () => ({ default: () => <div /> }))
vi.mock('./today/TodayTab', () => ({ default: () => <div /> }))
vi.mock('./analogues/AnaloguesTab', () => ({ default: () => <div /> }))
vi.mock('../../context/AuthContext', () => ({ useAuth: () => ({ user: { role: 'user' } }) }))
vi.mock('../../hooks/useFlagged', () => ({
  useFlagged: () => ({ flagged: [], toggle: () => {}, remove: () => {}, isFlagged: () => false,
                       isShared: false, toggleShare: () => {}, flaggedName: 'Flagged',
                       renameFlagged: () => {} }),
}))
vi.mock('../../hooks/useLiveBreadth', () => ({
  useLiveBreadth: () => ({ row: null, stamp: null, superseded: true }),
  formatLiveClock: () => 'now',
}))

// 40 sessions is plenty for the shell; the pills do not read the rows.
const ROWS = Array.from({ length: 40 }, (_, i) => ({
  date: `2026-08-${String(40 - i).padStart(2, '0')}`,
  breadth_score: 70 - (i % 10), uct_exposure: 60, pct_above_50sma: 55,
  up_4pct_today: 200, down_4pct_today: 100, vix: 16,
}))
vi.mock('swr', () => ({
  default: () => ({ data: { rows: ROWS, days: 90 }, isLoading: false, error: null, mutate: () => {} }),
  useSWRConfig: () => ({ mutate: () => {} }),
}))

import Breadth, { VIEWS_DAY_CHOICES, MONITOR_WINDOW } from '../Breadth'

const pills = () => screen.getAllByRole('button')
  .map(b => b.textContent).filter(t => /^\d+d$/.test(t))

describe('breadth window', () => {
  it('every tab reads the fixed Monitor window', () => {
    // The Monitor no longer offers a WIDTH choice — its Time Navigator moves
    // WHERE a fixed span ends. The Views tab, the only one with its own
    // 90/180/365 pills, was retired 2026-11-30, so this is the one window.
    expect(MONITOR_WINDOW).toBe(90)
    // Kept ONLY to parse an old Views link's `?days=` before it is dropped.
    expect(VIEWS_DAY_CHOICES[0]).toBe(MONITOR_WINDOW)
  })
})

// The Monitor sheet dropped its 30/60/90 width pills for the Time Navigator
// date box, and the Views tab (which carried 90/180/365) is gone — so no tab
// renders an `Nd` window pill any more, and the status line can never pair a
// count with a window it no longer describes (the retired staleWindowLabel rail).
describe('no tab renders a window pill', () => {
  it('the Monitor tab shows the Time Navigator date box, not window pills', () => {
    render(<Breadth />)
    expect(screen.getByPlaceholderText('M/D/YYYY')).toBeInTheDocument()
    expect(pills()).toEqual([])
  })

  it('…and neither does any other tab', () => {
    const { container } = render(<Breadth />)
    for (const label of ['Today', 'Charts', 'Positioning']) {
      fireEvent.click(within(container).getByRole('button', { name: label }))
      expect(pills(), `${label} rendered a window pill`).toEqual([])
    }
    expect(within(container).queryByRole('button', { name: 'Views' })).toBeNull()
  })
})

/**
 * 🔴 A WINDOW CHANGE BLANKED THE WHOLE PAGE (history: on the since-retired Views
 * tab it also UNMOUNTED the views).
 *
 * Every window pill changed the page's SWR key, and without `keepPreviousData`
 * `data` is `undefined` for the whole of the new (successful) fetch — so `rows`
 * empties, the monitor table and the Daily hero blank and rebuild, and
 * `BreadthViews`, which is gated on `rows.length > 0`, unmounts and remounts.
 * That remount is what resurrected a spent `?view=` link
 * (`breadthUrlRoute.test.jsx` holds that half).
 *
 * ⛔ THE MOCK ABOVE CANNOT SEE THIS OPTION — it answers every key itself, so no
 * render test in this file can tell the flag from its absence. The option is
 * therefore read out of the file by AST, off the `useSWR` call that actually
 * loads the window, rather than grepped: `useSWR` appears in this page more than
 * once and a grep for the flag name would match a comment.
 */
const HERE = path.dirname(fileURLToPath(import.meta.url))

describe('the page holds the previous window while the next one loads', () => {
  const optionsOfBreadthMonitorSWR = () => {
    const src = fs.readFileSync(path.join(HERE, '..', 'Breadth.jsx'), 'utf8').replace(/\r\n/g, '\n')
    const tree = Parser.extend(jsx()).parse(src, { ecmaVersion: 'latest', sourceType: 'module' })
    let found = null
    const walk = (n) => {
      if (!n || typeof n.type !== 'string') return
      if (n.type === 'CallExpression' && n.callee.type === 'Identifier' && n.callee.name === 'useSWR') {
        const key = src.slice(n.arguments[0].start, n.arguments[0].end)
        // The windowed Views/Overview fetch — the one keyed by `effectiveDays`.
        // (The Monitor tab now has its own separate full-timeline fetches.)
        if (key.includes('/api/breadth-monitor') && key.includes('effectiveDays')) found = n
      }
      for (const k of Object.keys(n)) {
        const v = n[k]
        if (Array.isArray(v)) v.forEach(c => c && typeof c.type === 'string' && walk(c))
        else if (v && typeof v.type === 'string') walk(v)
      }
    }
    walk(tree)
    if (!found) throw new Error('Breadth.jsx no longer calls useSWR on /api/breadth-monitor — this rail cannot read the contract')
    const opts = found.arguments[2]
    if (!opts || opts.type !== 'ObjectExpression') {
      throw new Error('that useSWR call has no options object literal — re-read it before trusting this rail')
    }
    return Object.fromEntries(opts.properties.map(p => [
      p.key.name ?? p.key.value, src.slice(p.value.start, p.value.end),
    ]))
  }

  it('asks SWR to keep the previous window until the next resolves', () => {
    expect(optionsOfBreadthMonitorSWR().keepPreviousData).toBe('true')
  })

  it('CONTROL: the probe reads the real options object, not an empty one', () => {
    // Without this, a rail that silently found nothing would report the flag as
    // `undefined` and could never distinguish that from the flag being removed.
    // ⛔ It asserts a SIBLING the real check is not looking at, and nothing about
    // the option under test — a control that also goes red on the mutation is
    // not a control.
    expect(optionsOfBreadthMonitorSWR().refreshInterval).toBeTruthy()
  })
})
