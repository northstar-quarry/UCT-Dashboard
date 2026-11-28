// (follow-up of #3033) THE PRESSED TIMEFRAME SAYS IT IS PENDING while its chart still holds the previous frame: only the
// active button carries the mark, and none does when the chart is not holding.
import { describe, it, expect } from 'vitest'
import { render, cleanup } from '@testing-library/react'
import ChartTfBar from './ChartTfBar'

const styles = { tfBar: 'bar', tfBtn: 'btn', tfBtnActive: 'act', tfBtnPending: 'pend' }
const TFS = [['1', '1m'], ['5', '5m'], ['D', '1D']]

describe('ChartTfBar pending mark', () => {
  it('marks only the active button while pending', () => {
    cleanup()
    const { getByText } = render(<ChartTfBar tf="1" visibleTfs={TFS} onTf={() => {}} showMenu={false} styles={styles} pending />)
    expect(getByText('1m').getAttribute('data-pending')).toBe('true')
    expect(getByText('1m').getAttribute('aria-busy'), 'the pending state is announced on the button').toBe('true')
    expect(getByText('1m').className).toContain('pend')
    expect(getByText('5m').getAttribute('data-pending')).toBeNull()
    expect(getByText('1D').className).not.toContain('pend')
  })
  it('CONTROL: no mark when the chart is not holding', () => {
    cleanup()
    const { getByText } = render(<ChartTfBar tf="1" visibleTfs={TFS} onTf={() => {}} showMenu={false} styles={styles} />)
    expect(getByText('1m').getAttribute('data-pending')).toBeNull()
    expect(getByText('1m').className).not.toContain('pend')
  })
  it('(review of #3074) a pending CUSTOM timeframe (not on the bar) marks the overflow menu trigger', () => {
    cleanup()
    const { getByLabelText, getByText } = render(<ChartTfBar tf="240" visibleTfs={TFS} onTf={() => {}} styles={styles} pending />)
    expect(getByLabelText('More timeframes').getAttribute('data-pending')).toBe('true')
    expect(getByText('1m').getAttribute('data-pending')).toBeNull()
  })
  it('CONTROL: a pending timeframe on the bar leaves the menu trigger unmarked', () => {
    cleanup()
    const { getByLabelText } = render(<ChartTfBar tf="1" visibleTfs={TFS} onTf={() => {}} styles={styles} pending />)
    expect(getByLabelText('More timeframes').getAttribute('data-pending')).toBeNull()
  })
})
