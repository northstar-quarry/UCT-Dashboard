/* The chart title's built-in ink follows the header's canvas (12-20, a member's LIGHT main chart): the fixed white title
 * was near-invisible on a cream header (multi chart cells, breadth grid cards). A dark header keeps the owner's white
 * (HEADER_TITLE_WHITE); a light one takes the canvas's strong text; only a SAVED title colour is "custom".
 */
import { describe, it, expect, vi } from 'vitest'
import { render } from '@testing-library/react'
import { chartHeaderStyleVars, canvasEntry } from './headerChrome'
import { HEADER_TITLE_WHITE } from './headerDefaultColors'
import { parseColor, luminance } from '../../../utils/dividerColor'

vi.mock('../../CompanyLogo', () => ({ default: () => null }))
vi.mock('../../../pages/charts/widgets/ChartDayGain', () => ({ default: () => null }))
vi.mock('../../../pages/charts/widgets/ChartMarketClock', () => ({ default: () => null }))
import ChartIdentityRow from './ChartIdentityRow'

const styles = new Proxy({}, { get: (_, k) => String(k) })

describe('the chart title ink', () => {
  it('a dark header keeps the built-in white title', () => {
    expect(chartHeaderStyleVars(canvasEntry('#0f0f0f'))['--chart-title-ink']).toBe(HEADER_TITLE_WHITE)
  })

  it('a LIGHT header takes the canvas\'s strong (dark) text, readable on the cream', () => {
    const v = chartHeaderStyleVars(canvasEntry('#fcf3cf'))
    const ink = v['--chart-title-ink']
    expect(ink).toBe(v['--widget-text-strong'])
    expect(luminance(parseColor(ink))).toBeLessThan(0.2)
  })

  it('the header look marks the title custom only for a SAVED colour; the built-in default is left to the header ink', () => {
    const base = { sym: 'CABO', displayLabel: 'CABO (Cable One)', logoSym: null, showClock: false, showChange: false, integratedHeaderLook: true, styles }
    const { container, rerender } = render(<ChartIdentityRow {...base} defaultLabelColor={HEADER_TITLE_WHITE} />)
    expect(container.querySelector('[data-sym-ticker]').hasAttribute('data-sym-custom')).toBe(false)
    expect(container.querySelector('[data-sym-wrap]').style.color).toBe('')
    rerender(<ChartIdentityRow {...base} defaultLabelColor={HEADER_TITLE_WHITE} labelColor="#ff0000" />)
    expect(container.querySelector('[data-sym-ticker]').hasAttribute('data-sym-custom')).toBe(true)
    expect(container.querySelector('[data-sym-wrap]').style.color).toBe('rgb(255, 0, 0)')
  })
})
