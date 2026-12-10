// Create indicator, one tap on the phone's thumb-zone toolbar (2026-12-09).
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, within } from '@testing-library/react'
import MobileChartToolbar, { CREATE_INDICATOR_TOOLBAR_LABEL } from './MobileChartToolbar'

const doors = () => ({ onOpenType: vi.fn(), onOpenIndicators: vi.fn(), onOpenWatchlist: vi.fn(), onOpenMore: vi.fn() })

describe('MobileChartToolbar — Create indicator', () => {
  it('⭐ one tap calls the opener it was handed, and nothing else', () => {
    const d = doors()
    const onCreateIndicator = vi.fn()
    render(<MobileChartToolbar {...d} onCreateIndicator={onCreateIndicator} />)
    const bar = screen.getByRole('toolbar', { name: 'Chart controls' })
    const btn = within(bar).getByRole('button', { name: CREATE_INDICATOR_TOOLBAR_LABEL })
    btn.focus()
    expect(document.activeElement).toBe(btn)   // a real button: keyboard reachable
    fireEvent.click(btn)
    expect(onCreateIndicator).toHaveBeenCalledTimes(1)
    expect(d.onOpenIndicators).not.toHaveBeenCalled()
    // the stable "Indicators" name the wire test queries is unchanged
    expect(within(bar).getByRole('button', { name: 'Indicators' })).toBeTruthy()
  })
  it('CONTROL: without an opener (an account that may not use it) there is no button', () => {
    render(<MobileChartToolbar {...doors()} />)
    expect(screen.queryByRole('button', { name: CREATE_INDICATOR_TOOLBAR_LABEL })).toBeNull()
    expect(screen.getAllByRole('button')).toHaveLength(4)
  })
})
