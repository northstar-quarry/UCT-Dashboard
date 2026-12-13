// "Hide Compass" (owner 2026-12-13): the orb's ⋮ menu takes it off the screen; only Settings › Compass brings it back.
//   H1 hidden is remembered on this device, and every reader follows a change at once (same tab and other tabs)
//   H2 the ⋮ menu offers Hide Compass beside Minimize, and choosing it hides the orb
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup, act, renderHook } from '@testing-library/react'
import { isOrbHidden, setOrbHidden, useOrbHidden, ORB_HIDDEN_KEY } from './orbVisibility'

vi.mock('../../hooks/useRealtimeSession', () => ({ default: () => ({ connect: vi.fn(), disconnect: vi.fn() }) }))
vi.mock('../../context/VoiceContext', () => ({ useVoice: () => ({ status: 'idle', mode: 'c' }) }))
import AgentPicker from './AgentPicker'

beforeEach(() => {
  localStorage.clear()
  vi.stubGlobal('fetch', vi.fn(() => Promise.resolve({ ok: true, json: () => Promise.resolve({ agents: [] }) })))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('Hide Compass', () => {
  it('H1 remembered on this device; readers follow at once', () => {
    const { result } = renderHook(() => useOrbHidden())
    expect(result.current).toBe(false)
    act(() => setOrbHidden(true))
    expect(result.current).toBe(true)
    expect(isOrbHidden()).toBe(true)
    expect(localStorage.getItem(ORB_HIDDEN_KEY)).toBe('1')
    act(() => setOrbHidden(false))
    expect(result.current).toBe(false)
    // another tab turned it off
    act(() => {
      localStorage.setItem(ORB_HIDDEN_KEY, '1')
      window.dispatchEvent(new StorageEvent('storage', { key: ORB_HIDDEN_KEY }))
    })
    expect(result.current).toBe(true)
  })

  it('H2 the ⋮ menu offers it, and it hides the orb', () => {
    const onHide = vi.fn(() => setOrbHidden(true))
    render(<AgentPicker onMinimize={() => {}} onHide={onHide} />)
    fireEvent.click(screen.getByRole('button', { name: 'Choose a specialist agent' }))
    expect(screen.getByText('Minimize Compass')).toBeTruthy()
    fireEvent.click(screen.getByText('Hide Compass'))
    expect(onHide).toHaveBeenCalledTimes(1)
    expect(isOrbHidden()).toBe(true)
    expect(screen.queryByText('Hide Compass')).toBeNull()          // the menu closed
  })
})
