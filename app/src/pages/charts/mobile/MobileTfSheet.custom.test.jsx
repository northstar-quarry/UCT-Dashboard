// ROUND-3 #7 (lane CH): "+ Custom" on the phone timeframe sheet, the desktop timeframe menu's "Add custom interval"
// model: a count and a unit become a code through makeTfCode; with the host's writer the code is saved and the chart
// switches to it (the desktop's addCustomTf shape), without one the chart still switches.
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import { describe, it, expect, vi, afterEach } from 'vitest'
import MobileTfSheet from './MobileTfSheet'

afterEach(cleanup)
const open = (props = {}) => {
  const p = { open: true, onClose: vi.fn(), tf: 'D', onTf: vi.fn(), ...props }
  render(<MobileTfSheet {...p} />)
  return p
}
const build = (count, unitLabel) => {
  fireEvent.click(screen.getByTestId('tf-add-custom'))
  fireEvent.change(screen.getByLabelText('Interval count'), { target: { value: String(count) } })
  fireEvent.click(screen.getByRole('radio', { name: unitLabel }))
}

describe('phone custom timeframe', () => {
  it.each([[45, 'Min', '45', '45m'], [2, 'Hours', '120', '2h'], [3, 'Days', '3D', '3D'], [1, 'Weeks', 'W', '1W']])(
    '%s %s is the code %s ("Add %s")', (n, unit, code, label) => {
      const p = open({ onAddCustom: vi.fn() })
      build(n, unit)
      fireEvent.click(screen.getByRole('button', { name: `Add ${label}` }))
      expect(p.onAddCustom).toHaveBeenCalledWith(code)
      expect(p.onTf).not.toHaveBeenCalled()
      expect(p.onClose).toHaveBeenCalled()
    })

  it('no count, no add (the button is disabled and says only Add)', () => {
    const p = open({ onAddCustom: vi.fn() })
    fireEvent.click(screen.getByTestId('tf-add-custom'))
    const add = screen.getByRole('button', { name: 'Add' })
    expect(add.disabled).toBe(true)
    fireEvent.click(add)
    expect(p.onAddCustom).not.toHaveBeenCalled()
  })

  it('without a writer the chart still switches to the built interval', () => {
    const p = open()
    build(10, 'Min')
    fireEvent.click(screen.getByRole('button', { name: 'Add 10m' }))
    expect(p.onTf).toHaveBeenCalledWith('10')
  })

  it('saved customs and the current custom code are in the grid', () => {
    open({ tf: '195', customTfs: ['45'] })
    expect(screen.getByRole('option', { name: '45m' })).toBeTruthy()
    expect(screen.getByRole('option', { name: '195m' }).getAttribute('aria-selected')).toBe('true')
  })
})
