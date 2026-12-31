import { render, screen } from '@testing-library/react'
import { describe, it, expect, afterEach } from 'vitest'
import { MemoryRouter } from 'react-router-dom'
import DayCell from './DayCell'

const cell = { date: '2026-06-09', day: 9, inMonth: true }

function renderCell(props) {
  return render(
    <MemoryRouter>
      <DayCell cell={cell} {...props} />
    </MemoryRouter>,
  )
}

describe('DayCell P&L display', () => {
  it('closed basis: hides $ on a no-trade day (only color tint)', () => {
    // A day with a net-liq delta but no closed trades — closed basis must NOT
    // render a dollar figure (legacy behavior).
    renderCell({
      summary: { pnlDollar: 312.5, pnlPercent: 0.02, rSum: 0, tradeCount: 0 },
      mode: 'pct',
      basis: 'closed',
    })
    expect(screen.queryByText(/\$312/)).toBeNull()
  })

  it('account basis: shows the daily $ change on a no-trade day', () => {
    renderCell({
      summary: { pnlDollar: 312.5, pnlPercent: 0.02, rSum: 0, tradeCount: 0 },
      mode: 'pct',
      basis: 'account',
    })
    expect(screen.getByText(/\$312/)).toBeInTheDocument()
  })

  it('account basis: shows a negative daily $ change too', () => {
    renderCell({
      summary: { pnlDollar: -158.0, pnlPercent: -0.012, rSum: 0, tradeCount: 0 },
      mode: 'pct',
      basis: 'account',
    })
    expect(screen.getByText(/-\$158/)).toBeInTheDocument()
  })

  it('shows $ on a trade day under either basis', () => {
    renderCell({
      summary: { pnlDollar: 500, pnlPercent: 0.03, rSum: 1.2, tradeCount: 2 },
      mode: 'pct',
      basis: 'closed',
    })
    expect(screen.getByText(/\$500/)).toBeInTheDocument()
    expect(screen.getByText(/2 trades/)).toBeInTheDocument()
  })
})

describe('DayCell tilt glyph', () => {
  // Set the psychology override directly on localStorage BEFORE render (the flag
  // hook reads it on the first paint) — no event dispatch, so no act() churn.
  afterEach(() => localStorage.removeItem('uct.j2.feature.psychology'))

  const tiltSummary = { pnlDollar: -150, pnlPercent: -0.01, rSum: -2, tradeCount: 3, tilt: true }

  it('renders the tilt glyph when tilt=true and the psychology flag is on (default)', () => {
    renderCell({ summary: tiltSummary, mode: 'pct' })
    expect(screen.getByTitle(/Tilt day/)).toBeInTheDocument()
  })

  it('renders no tilt glyph when tilt is false', () => {
    renderCell({
      summary: { pnlDollar: 200, pnlPercent: 0.01, rSum: 1, tradeCount: 2, tilt: false },
      mode: 'pct',
    })
    expect(screen.queryByTitle(/Tilt day/)).toBeNull()
  })

  it('renders no tilt glyph when the psychology flag is off', () => {
    localStorage.setItem('uct.j2.feature.psychology', '0')
    renderCell({ summary: tiltSummary, mode: 'pct' })
    expect(screen.queryByTitle(/Tilt day/)).toBeNull()
  })
})

describe('DayCell marks', () => {
  const marks = () => screen.queryAllByRole('img').map((m) => m.getAttribute('aria-label'))
  it('a day with a note and no trade has its note mark, and says so', () => {
    renderCell({ noted: true })
    expect(marks()).toEqual(['Has a note'])
    expect(screen.getByRole('button').getAttribute('aria-label')).toBe('Tuesday, June 9, no trades, Has a note')
  })
  it('shows two at most, the most urgent first, and says all of them', () => {
    renderCell({ summary: { pnlDollar: -150, pnlPercent: -0.01, rSum: -2, tradeCount: 3, tilt: true, hasNotes: true, expiringCount: 2 }, mode: 'pct' })
    expect(marks()).toEqual(['Tilt day: quick losses or a revenge trade', 'Has a note'])
    expect(screen.getByRole('button').getAttribute('aria-label')).toBe('Tuesday, June 9, P&L -$150.00, 3 trades, Tilt day: quick losses or a revenge trade, Has a note, 2 option trades expire')
  })
})

describe('DayCell: the second figure is the one the day is coloured by', () => {
  const day = { pnlDollar: 500, pnlPercent: 0.03, rSum: 1.2, tradeCount: 1 }
  it.each([['pct', '+3.00%'], ['r', '+1.2R'], ['dollar', '']])('%s', (mode, figure) => {
    const { container } = renderCell({ summary: day, mode, basis: 'closed' })
    expect(container.querySelector('[class*=_small_]').textContent).toBe(`1 trade${figure}`)
  })
})

describe('DayCell coloured by R', () => {
  it.each([['a day whose trades had no R', null, '1 trade—'], ['one that came out even', 0, '1 trade0R']])('%s', (_name, rSum, words) => {
    const { container } = renderCell({ summary: { pnlDollar: 500, pnlPercent: 0.03, rSum, tradeCount: 1 }, mode: 'r', basis: 'closed' })
    expect(container.querySelector('[class*=_small_]').textContent).toBe(words)
    expect(container.querySelector('button').style.background).toBe('')      // neither has a gain or a loss in R to show
  })
})

describe('DayCell opens the day page', () => {
  it('and says where it was opened from, so the day page can go back to a board', async () => {
    const { Routes, Route, useLocation } = await import('react-router-dom')
    const { fireEvent } = await import('@testing-library/react')
    function Day() {
      const l = useLocation()
      return <output data-testid="day">{l.pathname + ' from ' + l.state?.from}</output>
    }
    const { container } = render(
      <MemoryRouter initialEntries={['/journal/boards?b=risk']}>
        <Routes>
          <Route path="/journal/boards" element={<DayCell cell={cell} summary={{ pnlDollar: 5, pnlPercent: 0.01, rSum: 0, tradeCount: 1 }} mode="pct" basis="closed" />} />
          <Route path="*" element={<Day />} />
        </Routes>
      </MemoryRouter>,
    )
    fireEvent.click(container.querySelector('button, [role="button"]') || container.firstChild)
    expect(screen.getByTestId('day').textContent).toBe('/journal-2-0/calendar/2026-06-09 from /journal/boards?b=risk')
  })
})

describe('DayCell without much room', () => {
  const day = { pnlDollar: -1536.3, pnlPercent: -0.0154, rSum: -1, tradeCount: 2 }
  it('writes a figure its narrow day has room for, and the whole one with room', () => {
    const { unmount } = renderCell({ summary: day, mode: 'pct', basis: 'closed', narrow: 'tight' })
    expect(screen.getByText('\u2212$1.5K')).toBeInTheDocument()
    unmount()
    renderCell({ summary: day, mode: 'pct', basis: 'closed' })
    expect(screen.getByText(/1,536\.30/)).toBeInTheDocument()
  })
  it('five digits go without their decimal, six and more as anywhere else', () => {
    const words = [9949, 10449, -55555, 99400, 123456].map((pnlDollar) => {
      const { container, unmount } = renderCell({ summary: { ...day, pnlDollar }, mode: 'pct', basis: 'closed', narrow: 'tight' })
      const said = container.querySelector('[class*=_pnl_]').textContent; unmount(); return said
    })
    expect(words).toEqual(['+$9.9K', '+$10K', '\u2212$56K', '+$99K', '+$123K'])
  })
})
