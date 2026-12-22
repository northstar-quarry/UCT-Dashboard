// The indicator inspector's "More actions" menu from the keyboard (member-experience audit 2026-12-21): it said it was
// a menu and the arrow keys did nothing. The real Chart Settings window, on a built-in the member has on the chart.
import { useState } from 'react'
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import ChartSettingsModal from './ChartSettingsModal'
import { mergeChartSettings } from './chartDefaults'
import * as registry from './engine/nativeRegistry'
import { setIndicatorEnabled } from './engine/instanceControls'

afterEach(cleanup)

function Host({ doors }) {
  const [cs, setCs] = useState(() => setIndicatorEnabled(mergeChartSettings({}), 'rsi', true, registry))
  return <ChartSettingsModal open settings={cs} onChange={setCs} onClose={() => {}} definitionDoors={doors} />
}
function openInspector(doors) {
  render(<Host doors={doors} />)
  fireEvent.click(screen.getByRole('tab', { name: /Indicators/i }))
  const row = [...document.body.querySelectorAll('[data-structure-row]')]
    .find((r) => /Relative Strength Index/.test(r.textContent || ''))
  expect(row, 'the RSI row is listed').toBeTruthy()
  fireEvent.click(row)
  return screen.getByRole('button', { name: 'More actions' })
}
const doors = () => ({ canModify: () => true, modify: vi.fn(), editFormula: vi.fn(), customCopy: vi.fn() })

describe('the inspector\'s More actions menu', () => {
  it('opens with focus on a row, and Escape closes it and gives focus back to its button', () => {
    const more = openInspector(doors())
    fireEvent.click(more)
    const menu = screen.getByTestId('inspector-definition-actions')
    const rows = [...menu.querySelectorAll('[role="menuitem"]:not(:disabled)')]
    expect(rows.length, 'the menu has a row that can be pressed').toBeGreaterThan(0)
    expect(document.activeElement).toBe(rows[0])
    fireEvent.keyDown(menu, { key: 'Escape' })
    expect(screen.queryByTestId('inspector-definition-actions')).toBeNull()
    expect(document.activeElement).toBe(more)
  })
  it('CONTROL: Escape in the menu does not close the settings window behind it', () => {
    const more = openInspector(doors())
    fireEvent.click(more)
    fireEvent.keyDown(screen.getByTestId('inspector-definition-actions'), { key: 'Escape' })
    expect(screen.getByRole('button', { name: 'More actions' })).toBe(more)
  })
})
