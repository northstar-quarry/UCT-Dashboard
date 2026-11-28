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
})
