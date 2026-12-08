import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import WidgetSettingsSection, { WidgetLookContext } from './WidgetSettingsSection'
import { PRESETS, DEFAULT_DENSITY, presetValues } from './boardDensity'

const ms = new Proxy({}, { get: (_, k) => String(k) })
const mount = (look) => render(
  <WidgetLookContext.Provider value={look}><WidgetSettingsSection ms={ms} /></WidgetLookContext.Provider>)

describe('Chart settings → Widgets (owner 12-07: 12-14 looks, then customize)', () => {
  it('offers 12-14 looks, Standard first', () => {
    expect(PRESETS.length).toBeGreaterThanOrEqual(12)
    expect(PRESETS.length).toBeLessThanOrEqual(14)
    expect(PRESETS[0].id).toBe('standard')
  })
  it('renders nothing off the board (no context)', () => {
    const { container } = render(<WidgetSettingsSection ms={ms} />)
    expect(container.innerHTML).toBe('')
  })
  it('marks the current look and applies a picked one in full', () => {
    const setDensity = vi.fn()
    mount({ density: presetValues('compact'), setDensity })
    const radios = screen.getAllByRole('radio')
    expect(radios).toHaveLength(PRESETS.length)
    expect(radios.filter(r => r.getAttribute('aria-checked') === 'true').map(r => r.dataset.preset)).toEqual(['compact'])
    fireEvent.click(document.querySelector('[data-preset="terminal"]'))
    expect(setDensity).toHaveBeenCalledWith(presetValues('terminal'))
  })
  it('Reset to Standard shows only when something changed', () => {
    const setDensity = vi.fn()
    const { unmount } = mount({ density: { ...DEFAULT_DENSITY }, setDensity })
    expect(screen.queryByText('Reset to Standard')).toBeNull()
    unmount()
    mount({ density: presetValues('dense'), setDensity })
    fireEvent.click(screen.getByText('Reset to Standard'))
    expect(setDensity).toHaveBeenCalledWith({ ...DEFAULT_DENSITY })
  })
})

describe('Customize is folded away on a ready-made look, open on your own mix', () => {
  it('a look: dropdowns hidden until Customize is pressed', () => {
    mount({ density: presetValues('focus'), setDensity: vi.fn() })
    expect(document.querySelector('[data-setting="rows"]')).toBeNull()
    fireEvent.click(screen.getByTestId('widget-customize'))
    expect(document.querySelector('[data-setting="rows"]')).not.toBeNull()
    expect(document.querySelector('[data-setting="legend"]')).not.toBeNull()   // the Charts group is there
  })
  it('your own mix: open from the start', () => {
    mount({ density: { ...DEFAULT_DENSITY, rows: 'dense', legend: 'price' }, setDensity: vi.fn() })
    expect(document.querySelector('[data-setting="rows"]')).not.toBeNull()
  })
})
