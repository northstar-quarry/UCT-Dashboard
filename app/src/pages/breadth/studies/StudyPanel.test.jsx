/**
 * The REAL lenses mount inside a Study panel without crashing on synthetic monitor rows —
 * the wiring test (`StudiesCharts.test.jsx`) stubs them, this one does not.
 */
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, waitFor, cleanup } from '@testing-library/react'
import { SWRConfig } from 'swr'
import StudyPanel from './StudyPanel'
import { STUDY_IDS } from './studies'

function rows(n) {
  const out = []
  const start = Date.parse('2026-01-02T00:00:00Z')
  for (let i = 0; i < n; i += 1) {
    const d = new Date(start + i * 86400000).toISOString().slice(0, 10)
    const w = Math.sin(i / 7)
    out.push({
      date: d,
      pct_above_50sma: 50 + 30 * w,
      pct_above_200sma: 55 + 20 * w,
      pct_above_20sma: 50 + 35 * w,
      breadth_score: 50 + 25 * w,
      sp500_close: 100 + i + 5 * w,
      qqq_close: 50 + i / 2,
      rsp_spy_ratio: 0.3 + 0.01 * w,
      iwm_qqq_ratio: 0.4 + 0.02 * w,
      vix: 15 + 3 * w,
      vxn: 18 + 3 * w,
      new_52w_highs: Math.round(100 + 50 * w),
      new_52w_lows: Math.round(60 - 30 * w),
      uct_exposure: 40 + 20 * w,
    })
  }
  return out
}

function mount(studyId) {
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({
    ok: true, status: 200, json: () => Promise.resolve({ rows: rows(80) }),
  })))
  render(
    <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}>
      <StudyPanel studyId={studyId} calendarDays={365} />
    </SWRConfig>,
  )
}

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('StudyPanel with the real lenses', () => {
  for (const id of STUDY_IDS) {
    it(`${id} renders its panel and session count`, async () => {
      mount(id)
      // The clock states the trail it draws (30 of the 80 loaded); the others the window.
      const want = id === 'clock' ? 'latest 30 sessions' : '80 sessions'
      await waitFor(() => expect(screen.getByTestId('study-as-of').textContent).toContain(want))
      expect(screen.getByTestId(`study-panel-${id}`)).toBeTruthy()
    })
  }

  it('an unknown study renders nothing', () => {
    const { container } = render(<StudyPanel studyId="nope" />)
    expect(container.innerHTML).toBe('')
  })
})
