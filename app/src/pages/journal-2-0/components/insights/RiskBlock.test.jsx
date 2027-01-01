import { describe, it, expect, vi } from 'vitest'
import { fireEvent, render, screen } from '@testing-library/react'

// RiskBlock draws the `risk` part it is given. The chart is stubbed with the option it was given, to read its bars.
const drawn = vi.hoisted(() => ({ option: null }))
vi.mock('echarts-for-react', () => ({ default: ({ option }) => { drawn.option = option; return <div data-testid="echart" /> } }))

import RiskBlock from './RiskBlock'

// The full shape of the backend's `_risk_section`.
const READY = {
  coverageReady: true,
  tradeCount: 22,
  decisiveCount: 20,
  noRCount: 2,
  rHistogram: [
    { bin: '< -3', count: 0 },
    { bin: '-3..-2', count: 1 },
    { bin: '-2..-1', count: 2 },
    { bin: '-1..0', count: 5 },
    { bin: '0..1', count: 3 },
    { bin: '1..2', count: 7 },
    { bin: '2..3', count: 2 },
    { bin: '> 3', count: 1 },
  ],
  expectancyR: 0.4,
  drawdown: { maxDrawdownDollar: 150, currentDrawdownDollar: 120, peakDate: '2026-04-01', troughDate: '2026-04-03' },
  streaks: { longestWin: 6, longestLoss: 4, current: { type: 'win', length: 2 } },
  lossStreakOdds: { winRate: 0.52, k: 5, perYear: 9 },
}
// A thin book: the backend holds every figure back and sends the counts.
const GATED = { coverageReady: false, tradeCount: 4, decisiveCount: 4, noRCount: 1, rHistogram: null, expectancyR: null, drawdown: null, streaks: null, lossStreakOdds: null }

const figures = () => Object.fromEntries([...document.querySelectorAll('dl > div')].map((d) => [d.querySelector('dt').textContent, d.querySelector('dd').textContent]))

describe('RiskBlock', () => {
  it('leads with the drawdown, a loss with its sign first, masked in privacy mode', () => {
    render(<RiskBlock risk={READY} />)
    expect(figures()).toEqual({
      'Max drawdown': '-$150.00', 'Drawdown now': '-$120.00', 'Average R': '+0.40R', 'Win rate': '52% (10 of 20)',
      'Longest winning streak': '6 wins', 'Longest losing streak': '4 losses', Now: '2 wins',
    })
    const max = screen.getByText('-$150.00')
    expect(max.closest('[data-lead]')).not.toBeNull()
    expect(max.closest('[data-tone="down"]')).not.toBeNull()
    for (const money of ['-$150.00', '-$120.00']) expect(screen.getByText(money).closest('[data-private]')).not.toBeNull()
  })

  it('no drawdown at all is a plain zero, neither up nor down', () => {
    render(<RiskBlock risk={{ ...READY, drawdown: { maxDrawdownDollar: 0, currentDrawdownDollar: 0 } }} />)
    expect(figures()['Drawdown now']).toBe('$0.00')
    expect(document.querySelectorAll('[data-tone="down"]')).toHaveLength(0)
  })

  it('says that a losing streak is chance, with the rate and how often it comes', () => {
    const { rerender } = render(<RiskBlock risk={READY} />)
    const said = () => screen.getByText(/losses in a row come/).textContent
    expect(said()).toBe('At a 52% win rate, 5 losses in a row come about 9 times a year. That is chance, not a broken plan.')
    rerender(<RiskBlock risk={{ ...READY, lossStreakOdds: { winRate: 0.52, k: 5, perYear: 1 } }} />)
    expect(said()).toContain('about 1 time a year')
    rerender(<RiskBlock risk={{ ...READY, lossStreakOdds: { winRate: 0.9, k: 5, perYear: 0.2 } }} />)
    expect(said()).toContain('come less than once a year')
    rerender(<RiskBlock risk={{ ...READY, lossStreakOdds: null }} />)
    expect(screen.queryByText(/losses in a row come/)).toBeNull()
  })

  it('draws the results in R, every range named in words, losses and wins in their own colour', () => {
    render(<RiskBlock risk={READY} />)
    expect(screen.getByRole('heading', { name: 'Results in R' })).toBeInTheDocument()
    expect(screen.getByRole('img', { name: 'Number of trades by result in R' })).toBeInTheDocument()
    const [ranges, borders] = drawn.option.xAxis
    expect(ranges.data).toEqual(['< -3R', '-3R to -2R', '-2R to -1R', '-1R to 0R', '0R to 1R', '1R to 2R', '2R to 3R', '> 3R'])
    // Along the axis stand the borders between the bars, one step apart, so none is left out on a narrow card.
    expect(borders).toMatchObject({ min: 0, max: 8, interval: 1 })
    expect(Array.from({ length: 9 }, (_, i) => borders.axisLabel.formatter(i))).toEqual(['', '-3R', '-2R', '-1R', '0R', '1R', '2R', '3R', ''])
    expect(drawn.option.tooltip.formatter([{ dataIndex: 1 }])).toContain('-3R to -2R')
    const bars = drawn.option.series[0].data
    expect(bars.map((b) => b.value)).toEqual([0, 1, 2, 5, 3, 7, 2, 1])
    const inks = bars.map((b) => b.itemStyle.color)
    expect(new Set(inks.slice(0, 4)).size).toBe(1)
    expect(new Set(inks.slice(4)).size).toBe(1)
    expect(inks[0]).not.toBe(inks[4])
  })

  it('counts the trades without an R out loud', () => {
    const { rerender } = render(<RiskBlock risk={READY} />)
    expect(screen.getByText('2 trades without an R are not in it')).toBeInTheDocument()
    rerender(<RiskBlock risk={{ ...READY, noRCount: 1 }} />)
    expect(screen.getByText('1 trade without an R is not in it')).toBeInTheDocument()
    rerender(<RiskBlock risk={{ ...READY, noRCount: 0 }} />)
    expect(screen.queryByText(/without an R/)).toBeNull()
  })

  it('what R means, and how trades from a broker and option trades get theirs, stands behind the "?"', () => {
    const { unmount } = render(<RiskBlock risk={READY} from={{ trueR: 3, maxRisk: 0 }} />)
    expect(screen.queryByText(/came without a stop/)).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'About results in R' }))
    expect(screen.getByRole('note').textContent).toContain('3 trades from your broker came without a stop.')
    expect(screen.getByRole('note').textContent).not.toMatch(/option/)
    unmount()
    render(<RiskBlock risk={READY} from={{ trueR: 0, maxRisk: 2 }} />)
    fireEvent.click(screen.getByRole('button', { name: 'About results in R' }))
    expect(screen.getByRole('note').textContent).toContain('The R of an option trade is its result against the most it could lose.')
    expect(screen.getByRole('note').textContent).not.toMatch(/broker/)
  })

  it.each([['a thin book', GATED, 4], ['no risk part at all', undefined, 0]])('%s: one line with the count, no figure and no chart', (_, risk, n) => {
    render(<RiskBlock risk={risk} />)
    expect(screen.getByText(`Drawdown, streaks and results in R show from 10 wins and losses on. You have ${n}.`)).toBeInTheDocument()
    expect(document.querySelector('dl')).toBeNull()
    expect(screen.queryByTestId('echart')).toBeNull()
    expect(screen.queryByText(/losses in a row come/)).toBeNull()
  })

  it('renders no emoji (all iconography via UIcon)', () => {
    const { container } = render(<RiskBlock risk={READY} />)
    expect(container.textContent).not.toMatch(/\p{Extended_Pictographic}/u)
  })
})
