import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'

const drawn = vi.hoisted(() => ({ options: [] }))
vi.mock('echarts-for-react', () => ({ default: ({ option }) => { drawn.options.push(option); return <div data-testid="echart" data-series={option.series.length} /> } }))

import RiskExitsSection from './RiskExitsSection'

// Too few analysed trades: the backend holds every figure back. Never an empty chart.
const none = { avgExitEfficiency: null, efficiencySampleSize: null, efficiencyExcludedNoFavorable: null, missedRTotal: null, avgMissedR: null, missedRSampleSize: null, efficiencyBuckets: [], actualVsPotential: null }
const NOT_READY = { ...none, coverage: { eligible: 8, computed: 3, optionsExcluded: 0 }, coverageReady: false }
const NO_TRADES = { ...none, coverage: { eligible: 0, computed: 0, optionsExcluded: 0 }, coverageReady: false }
const READY = {
  coverage: { eligible: 20, computed: 20, optionsExcluded: 2 },
  coverageReady: true,
  avgExitEfficiency: 0.62,
  efficiencySampleSize: 18,
  efficiencyExcludedNoFavorable: 2,
  missedRTotal: 4.5,
  avgMissedR: 0.25,
  missedRSampleSize: 18,
  efficiencyBuckets: [
    { bucket: '0-25%', count: 2 },
    { bucket: '25-50%', count: 5 },
    { bucket: '50-75%', count: 7 },
    { bucket: '75-100%', count: 4 },
  ],
  actualVsPotential: [{ i: 1, actual: 0.5, potential: 0.9 }, { i: 2, actual: 1.2, potential: 2.0 }],
}
const headings = () => screen.getAllByRole('heading').map((h) => h.textContent)
const figures = () => Object.fromEntries([...document.querySelectorAll('dl > div')].map((d) => [d.querySelector('dt').textContent, d.querySelector('dd').textContent]))

describe('RiskExitsSection', () => {
  it('says how far the night’s work is, draws nothing, and puts the risk part first, while there are no figures', () => {
    render(<RiskExitsSection data={NOT_READY} />)
    expect(screen.getByText("3 of 8 trades worked out so far. It is worked out at night from the day's prices.")).toBeInTheDocument()
    expect(screen.queryByTestId('echart')).toBeNull()
    expect(headings()).toEqual(['Risk', 'How much of the move you kept'])
  })

  it('no closed share trade: says what will be here', () => {
    render(<RiskExitsSection data={NO_TRADES} />)
    expect(screen.getByText('No closed share trades yet. Once you close one, this shows how much of the move you kept.')).toBeInTheDocument()
    expect(screen.queryByTestId('echart')).toBeNull()
  })

  it.each([[1, 'this is an option trade'], [12, 'all of these are option trades']])('%s ended option trades and no share trade: says so, and promises nothing', (n, words) => {
    render(<RiskExitsSection data={{ ...NO_TRADES, coverage: { eligible: 0, computed: 0, optionsExcluded: n } }} />)
    expect(screen.getByText(`This is measured on share trades, and ${words}.`)).toBeInTheDocument()
    expect(screen.queryByText(/No closed share trades yet/)).toBeNull()
  })

  it('a share worked out from fewer than ten trades is held back, whatever the server says', () => {
    render(<RiskExitsSection data={{ ...READY, coverage: { eligible: 4, computed: 4, optionsExcluded: 0 } }} />)
    expect(screen.getByText(/^This needs 10 trades; 4 of 4 are worked out so far\./)).toBeInTheDocument()
    expect(document.body.textContent).not.toContain('62%')
    expect(screen.queryByTestId('echart')).toBeNull()
  })

  it('leads with what was kept, then what was left, with the two charts under them', () => {
    render(<RiskExitsSection data={READY} />)
    expect(headings()).toEqual(['How much of the move you kept', 'Trades by how much was kept', 'Made and possible', 'Risk'])
    expect(figures()).toEqual({ 'Kept on average': '62%', 'Left on the table': '4.5R', 'Left per trade': '0.3R' })
    expect(screen.getByText('62%').closest('[data-lead]')).not.toBeNull()
    expect(screen.getAllByTestId('echart').map((c) => c.dataset.series)).toEqual(['1', '2'])
    // two lines, so both are named beside the chart
    expect(screen.getByText('What you made')).toBeInTheDocument()
    expect(screen.getByText('What was possible')).toBeInTheDocument()
  })

  it('names the borders of the ranges between the bars, which have room on any card, and the whole range in the tip', () => {
    drawn.options.length = 0
    render(<RiskExitsSection data={READY} />)
    const [kept] = drawn.options
    const [ranges, borders] = kept.xAxis
    expect(ranges.axisLabel).toEqual({ show: false })
    expect(borders).toMatchObject({ min: 0, max: 4, interval: 1 })
    expect([0, 1, 2, 3, 4].map((i) => borders.axisLabel.formatter(i))).toEqual(['0%', '25%', '50%', '75%', '100%'])
    expect(kept.tooltip.formatter([{ dataIndex: 3 }])).toBe('<b>75 to 100% of the move</b><br/>4 trades')
  })

  it('says which trades it stands on and which it leaves out', () => {
    const { rerender } = render(<RiskExitsSection data={READY} />)
    expect(screen.getByText('From 20 of 20 closed share trades. 2 trades never moved your way and are not in the average. 2 option trades are not in it.')).toBeInTheDocument()
    rerender(<RiskExitsSection data={{ ...READY, efficiencyExcludedNoFavorable: 1, coverage: { eligible: 12, computed: 11, optionsExcluded: 1 } }} />)
    expect(screen.getByText('From 11 of 12 closed share trades. 1 trade never moved your way and is not in the average. 1 option trade is not in it.')).toBeInTheDocument()
    rerender(<RiskExitsSection data={{ ...READY, efficiencyExcludedNoFavorable: 0, coverage: { eligible: 12, computed: 12, optionsExcluded: 0 } }} />)
    expect(screen.getByText('From 12 of 12 closed trades.')).toBeInTheDocument()
  })

  it('without two trades with an R the figures stand and the line says what it needs', () => {
    render(<RiskExitsSection data={{ ...READY, actualVsPotential: [] }} />)
    expect(figures()['Left on the table']).toBe('4.5R')
    expect(screen.getAllByTestId('echart')).toHaveLength(1)
    expect(screen.getByText('This line starts with two trades that have a stop.')).toBeInTheDocument()
  })
})
