// A save that asked for an alert opens the chart's own alert form on the saved copy, once the chart holds it (2027-01-02).
// The real toolbar; the studio and the form are stand-ins that say what they were handed.
import { createRef } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const H = vi.hoisted(() => ({ result: null }))
vi.mock('./builder/studio/IndicatorStudio', () => ({
  default: ({ onClose }) => <button type="button" data-testid="studio-done" onClick={() => onClose(H.result)}>done</button>,
}))
vi.mock('./IndicatorAlertPopover', () => ({ default: ({ initial }) => <div data-testid="form">{JSON.stringify(initial)}</div> }))
vi.mock('./builder/studio/BoardSaveReceipt', () => ({ default: () => <div data-testid="receipt" /> }))
vi.mock('./builder/studio/createIndicatorFlag', async (orig) => ({ ...(await orig()), useCreateIndicatorAccess: () => true }))
import ChartToolbar from './ChartToolbar'
import { mergeChartSettings } from './chartDefaults'
import { AuthContext } from '../../context/AuthContext'

const no = () => {}
const SETTINGS = mergeChartSettings({})
const ID = 'u_00000000a001'
const receipt = { status: 'complete', title: 'Saved', items: [], insight: { defId: ID } }
const page = (ref, chartInstances) => (
  <AuthContext.Provider value={{ isPaid: true, user: null, loading: false }}>
    <ChartToolbar ref={ref} activeTool="cursor" setActiveTool={no} color="#c9a84c" setColor={no} lineWidth={1} setLineWidth={no} hasSelection={false}
      onDelete={no} onClearAll={no} onUndo={no} onRedo={no} drawingCount={0} repeatMode={false} setRepeatMode={no} onStudioPreview={no}
      chartSettings={SETTINGS} onUpdateSettings={no} magnet={false} setMagnet={no} onReplayToggle={no} setLineStyle={no} setFontSize={no}
      currentSym="AAA" tf="D" chartInstances={chartInstances} />
  </AuthContext.Provider>
)
/** Open the studio, close it with `result`, then let the chart hold the saved copy. */
async function finish(result) {
  H.result = result
  const ref = createRef()
  const view = render(page(ref, []))
  await act(async () => { expect(ref.current.openCreateIndicator()).toBe(true) })
  const done = await screen.findByTestId('studio-done', {}, { timeout: 15000 })
  await act(async () => { fireEvent.click(done) })
  const before = screen.queryByTestId('form')
  await act(async () => { view.rerender(page(ref, [{ instanceId: 'i7', defId: ID }])) })
  return before
}
afterEach(cleanup)

describe('the alert form after a save that asked for one', () => {
  it('waits for the saved copy, then opens on the signal named, in the receipt\'s place', async () => {
    expect(await finish({ receipt, alertOn: { plotKey: 'dn' } }), 'nothing to open on yet').toBeNull()
    await waitFor(() => expect(screen.queryByTestId('form')).toBeTruthy())
    expect(JSON.parse(screen.getByTestId('form').textContent)).toEqual({ instanceId: 'i7', plotKey: 'dn' })
    expect(screen.queryByTestId('receipt')).toBeNull()
  }, 20000)
  it('opens on the indicator when no one signal was meant', async () => {
    await finish({ receipt, alertOn: { plotKey: null } })
    await waitFor(() => expect(screen.queryByTestId('form')).toBeTruthy())
    expect(JSON.parse(screen.getByTestId('form').textContent)).toEqual({ instanceId: 'i7' })
  }, 20000)
  it('CONTROL: a plain save keeps its receipt and opens no form', async () => {
    await finish({ receipt })
    await waitFor(() => expect(screen.queryByTestId('receipt')).toBeTruthy())
    expect(screen.queryByTestId('form')).toBeNull()
  }, 20000)
})
