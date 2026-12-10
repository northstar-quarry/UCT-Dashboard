import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import WidgetSettingsSection, { WidgetLookContext, ChartsOnBoardSection } from './WidgetSettingsSection'
import { PRESETS, DEFAULT_DENSITY, presetValues, lookOnly } from './boardDensity'

const ms = new Proxy({}, { get: (_, k) => String(k) })
const mount = (look) => render(
  <WidgetLookContext.Provider value={look}><WidgetSettingsSection ms={ms} /></WidgetLookContext.Provider>)

describe('Chart settings → Widgets (owner 12-08 audit: 8 looks, then your own, then customize)', () => {
  it('offers the 8 kept looks, Standard first, none hiding the column headers', () => {
    expect(PRESETS.map(p => p.id)).toEqual(['standard', 'comfortable', 'presentation', 'compact', 'clean', 'dense', 'terminal', 'datawall'])
    for (const p of PRESETS) expect(presetValues(p.id).colhead, p.id).not.toBe('hidden')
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
    expect(setDensity).toHaveBeenCalledWith(lookOnly(DEFAULT_DENSITY))   // the chart settings are Chart settings'
  })
})

describe('Customize is folded away on a ready-made look, open on your own mix', () => {
  it('a look: dropdowns hidden until Customize is pressed', () => {
    mount({ density: presetValues('clean'), setDensity: vi.fn() })
    expect(document.querySelector('[data-setting="rows"]')).toBeNull()
    fireEvent.click(screen.getByTestId('widget-customize'))
    expect(document.querySelector('[data-setting="rows"]')).not.toBeNull()
    expect(document.querySelector('[data-setting="legend"]')).toBeNull()   // the Charts group moved to Chart settings (12-09)
  })
  it('a saved look: marked, named, applied in full, and Customize stays folded', () => {
    const setDensity = vi.fn()
    const saved = [{ id: 'l1', name: 'Night desk', values: { rows: 'dense', legend: 'price' } }]
    mount({ density: { ...DEFAULT_DENSITY, rows: 'dense', legend: 'price' }, setDensity, savedLooks: saved, saveLook: vi.fn(), deleteLook: vi.fn() })
    const card = document.querySelector('[data-saved-look="l1"]')
    expect(card.getAttribute('aria-checked')).toBe('true')
    expect(screen.getAllByText('Night desk').length).toBe(2)   // the section hint and the card
    expect(document.querySelector('[data-setting="rows"]')).toBeNull()
    fireEvent.click(card)
    expect(setDensity).toHaveBeenCalledWith(lookOnly({ ...DEFAULT_DENSITY, rows: 'dense' }))   // a look never moves the charts
  })
  it('Save this mix asks for a name, saves it, and a saved look can be deleted', () => {
    const saveLook = vi.fn(), deleteLook = vi.fn()
    mount({ density: { ...DEFAULT_DENSITY, rows: 'dense' }, setDensity: vi.fn(), savedLooks: [{ id: 'l1', name: 'Old', values: {} }], saveLook, deleteLook })
    fireEvent.click(screen.getByTestId('save-look'))
    fireEvent.change(screen.getByLabelText('Name this look'), { target: { value: 'Scalping' } })
    fireEvent.click(screen.getByText('Save'))
    expect(saveLook).toHaveBeenCalledWith('Scalping')
    fireEvent.click(screen.getByLabelText('Delete the look Old'))
    expect(deleteLook).toHaveBeenCalledWith('l1')
  })
  it('a chart-only change keeps the look (the charts are set in Chart settings)', () => {
    mount({ density: { ...presetValues('dense'), legend: 'price', chartTools: 'hover' }, setDensity: vi.fn() })
    expect(document.querySelector('[data-preset="dense"]').getAttribute('aria-checked')).toBe('true')
  })
  it('Chart settings → Header & legend draws the four chart rows, writing the same board values', () => {
    const setDensity = vi.fn()
    render(<WidgetLookContext.Provider value={{ density: { ...DEFAULT_DENSITY }, setDensity }}><ChartsOnBoardSection ms={ms} /></WidgetLookContext.Provider>)
    expect([...document.querySelectorAll('[data-setting]')].map(e => e.dataset.setting)).toEqual(['chartHead', 'chartTools', 'legend', 'rangeBar'])
  })
  it('your own mix: open from the start', () => {
    mount({ density: { ...DEFAULT_DENSITY, rows: 'dense', legend: 'price' }, setDensity: vi.fn() })
    expect(document.querySelector('[data-setting="rows"]')).not.toBeNull()
  })
})
