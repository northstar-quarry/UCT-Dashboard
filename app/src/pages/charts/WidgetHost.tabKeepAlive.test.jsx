// ⚡ (2026-12-04, the owner's board: a widget tab click took 64-112 ms on the browser's clock, 21-78 ms of script mounting
// the tab's whole widget again) A VISITED TAB STAYS MOUNTED, HIDDEN, IN AN <Activity> (WidgetHost `keptTabs`).
//   K1 going back to a visited tab does not build its widget again (its state survives: constructed once)
//   K2 while hidden its effects are disconnected (nothing it subscribes runs), and showing it reconnects them
//   K3 only the shown tab is handed the header slots (a hidden one portals nothing into the header row)
//   K4 a closed tab is dropped
// Mutation proof: rendering only the active tab (the old body) -> K1 red; mode always 'visible' -> K2 red; the parked
// header slots replaced by the shown tab's -> K3 red; the panel boundary's resetKey removed -> K5 red.
import { render, act } from '@testing-library/react'
import { vi, describe, it, expect, beforeEach } from 'vitest'
import { useEffect, useState, useContext } from 'react'
import { WorkspaceContext } from './WorkspaceContext'
import { UctHeaderSlotContext } from './uctHeaderSlot'
import WidgetHost from './WidgetHost'

const seen = vi.hoisted(() => ({ built: { themes: 0, scanner: 0 }, live: { themes: 0, scanner: 0 }, slots: {} }))
function fake(name) {
  return function Fake() {
    useState(() => { seen.built[name] += 1; return 0 })
    useEffect(() => { seen.live[name] += 1; return () => { seen.live[name] -= 1 } }, [])
    seen.slots[name] = useContext(UctHeaderSlotContext)
    return <div data-testid={`body-${name}`}>{name}</div>
  }
}
vi.mock('./widgets/ThemesWidget', () => ({ default: fake('themes') }))
vi.mock('./widgets/ScannerWidget', () => ({ default: fake('scanner') }))
// K5: the REAL header, which throws while armed and showing the armed tab (WidgetHost.test.jsx's TERM-027 pattern)
const headerBomb = vi.hoisted(() => ({ on: false, seen: [] }))
vi.mock('./WidgetHeader', async (importOriginal) => {
  const Real = (await importOriginal()).default
  return { default: (props) => { headerBomb.seen.push(props.label); if (headerBomb.on) throw new Error('boom: simulated header crash'); return <Real {...props} /> } }
})

const wsValue = { groupSyms: { A: null, B: null, C: null, D: null }, setGroupSym: () => {} }
const host = (widget) => (
  <WorkspaceContext.Provider value={wsValue}>
    <WidgetHost widget={widget} onRemove={() => {}} onColorChange={() => {}} onOptsChange={() => {}} onReplaceWidget={() => {}} />
  </WorkspaceContext.Provider>
)
const slot = (active) => ({ id: 'w1', type: 'themes', color: 'A', opts: {}, wtabs: [{ id: 'wtS', type: 'scanner', color: 'A', opts: {} }], activeWtab: active })

beforeEach(() => { seen.built = { themes: 0, scanner: 0 }; seen.live = { themes: 0, scanner: 0 }; seen.slots = {} })

describe('a widget slot keeps its visited tabs', () => {
  it('K1 + K2 back to a visited tab: not built again; hidden it is disconnected, shown it reconnects', async () => {
    const r = render(host(slot(0)))
    expect(seen.built.themes).toBe(1)
    expect(seen.live.themes).toBe(1)
    await act(async () => { r.rerender(host(slot(1))) })          // to the Scanner tab
    expect(seen.built.scanner).toBe(1)
    expect(seen.live.scanner).toBe(1)
    expect(seen.live.themes, 'K2: the hidden tab runs no effect').toBe(0)
    await act(async () => { r.rerender(host(slot(0))) })          // back to Themes
    expect(seen.built.themes, 'K1: Themes was not built again').toBe(1)
    expect(seen.live.themes, 'K2: shown again, reconnected').toBe(1)
    expect(seen.live.scanner).toBe(0)
    await act(async () => { r.rerender(host(slot(1))) })
    expect(seen.built.scanner, 'K1: Scanner was not built again').toBe(1)
  })

  it('K3 only the shown tab gets the header slots', async () => {
    const r = render(host(slot(0)))
    await act(async () => { r.rerender(host(slot(1))) })
    expect(seen.slots.themes.claim, 'the hidden tab claims no header row').toBe(null)
    expect(seen.slots.themes.setScale).toBe(null)
  })

  it('K4 a closed tab is dropped', async () => {
    const r = render(host(slot(1)))
    expect(seen.live.scanner).toBe(1)
    await act(async () => { r.rerender(host({ id: 'w1', type: 'themes', color: 'A', opts: {}, wtabs: [], activeWtab: 0 })) })
    expect(r.queryByTestId('body-scanner')).toBe(null)
    expect(seen.live.scanner).toBe(0)
  })

  it('K5 a tab switch clears a tripped panel boundary', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      headerBomb.on = true
      const r = render(host(slot(0)))
      expect(r.getAllByRole('alert'), 'NON-VACUITY: the header threw and the panel shows its fallback').toHaveLength(1)
      headerBomb.on = false
      await act(async () => { r.rerender(host(slot(1))) })
      expect(r.queryAllByRole('alert'), 'the switch tried again').toHaveLength(0)
      expect(r.getByTestId('body-scanner')).toBeTruthy()
    } finally { headerBomb.on = false; spy.mockRestore() }
  })
})
