// ROUND-3 #7 (lane CH): bar replay on the phone. The replay was off on the phone for a UI-fit reason (the Replay button
// lived on the desktop toolbar the phone hides, and only the desktop ChartWidget built the step bar's controls), so the
// phone gets its own door (More → Bar replay → this sheet) and the same controls, from the same workspace doors.
import { render, screen, fireEvent, cleanup, renderHook, act } from '@testing-library/react'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { WorkspaceContext } from '../WorkspaceContext'
import usePhoneReplay from './usePhoneReplay'
import MobileReplaySheet, { monthsAgoIso } from './MobileReplaySheet'
import MobileMoreSheet from './MobileMoreSheet'

vi.mock('../../../hooks/useFlagged', () => ({ useFlagged: () => ({ isFlagged: () => false, toggle: () => {} }) }))
afterEach(cleanup)

const doors = (over = {}) => ({
  replayCutoff: null, replayLoadCutoff: null, replayPlayId: null, replaySpeed: 1,
  stepReplayTo: vi.fn(), setReplayPlayId: vi.fn(), setReplaySpeed: vi.fn(), exitReplay: vi.fn(), startReplayAt: vi.fn(),
  ...over,
})
const hookWith = (ws, id = 'phone-chart') => renderHook(() => usePhoneReplay(id), {
  wrapper: ({ children }) => <WorkspaceContext.Provider value={ws}>{children}</WorkspaceContext.Provider>,
})

describe('usePhoneReplay: the step bar props ChartWidget hands StockChart, for the phone chart', () => {
  it('no replay running: controls offered (to start one), no cutoff, live left to the pane', () => {
    const { result } = hookWith(doors())
    expect(result.current.props.replayCutoff).toBeNull()
    expect(result.current.props.replayControls.active).toBe(false)
    expect('liveUpdates' in result.current.props).toBe(false)
  })
  it('a running replay: load day, shown day, live off, and the bar is active', () => {
    const { result } = hookWith(doors({ replayCutoff: '2024-03-14', replayLoadCutoff: '2024-03-20' }))
    expect(result.current.props).toMatchObject({ replayCutoff: '2024-03-20', replayViewCutoff: '2024-03-14', liveUpdates: false })
    expect(result.current.props.replayControls.active).toBe(true)
  })
  it('the bar\'s buttons go to the workspace\'s one replay (step, play as this chart, speed, exit)', () => {
    const ws = doors({ replayCutoff: '2024-03-14' })
    const { result } = hookWith(ws)
    const c = result.current.props.replayControls
    c.step('2024-03-15'); c.play(true); c.play(false); c.setSpeed(5); c.exit()
    expect(ws.stepReplayTo).toHaveBeenCalledWith('2024-03-15')
    expect(ws.setReplayPlayId.mock.calls).toEqual([['phone-chart'], [null]])
    expect(ws.setReplaySpeed).toHaveBeenCalledWith(5)
    expect(ws.exitReplay).toHaveBeenCalled()
  })
  it('the phone chart that drove playback goes away: playback stops', () => {
    const ws = doors({ replayCutoff: '2024-03-14', replayPlayId: 'phone-chart' })
    const { unmount } = hookWith(ws)
    act(() => unmount())
    expect(ws.setReplayPlayId).toHaveBeenCalledWith(null)
  })
  it('a host without the workspace replay gets no props (no dead bar)', () => {
    const { result } = hookWith(doors({ stepReplayTo: undefined }))
    expect(result.current.props).toBeNull()
  })
})

describe('MobileReplaySheet', () => {
  it('a quick start replays from that day and closes', () => {
    const onStart = vi.fn(), onClose = vi.fn()
    render(<MobileReplaySheet open onClose={onClose} onStart={onStart} />)
    fireEvent.click(screen.getByRole('button', { name: '3 months ago' }))
    expect(onStart).toHaveBeenCalledWith(monthsAgoIso(3))
    expect(onClose).toHaveBeenCalled()
  })
  it('a picked date starts the replay; no date, no start', () => {
    const onStart = vi.fn()
    render(<MobileReplaySheet open onClose={() => {}} onStart={onStart} />)
    const go = screen.getByRole('button', { name: 'Start replay' })
    expect(go.disabled).toBe(true)
    fireEvent.change(screen.getByLabelText('Replay to'), { target: { value: '2008-03-14' } })
    fireEvent.click(go)
    expect(onStart).toHaveBeenCalledWith('2008-03-14')
  })
  it('while a replay runs it offers Update and Exit replay', () => {
    const onExit = vi.fn()
    render(<MobileReplaySheet open onClose={() => {}} active cutoff="2008-03-14" onStart={() => {}} onExit={onExit} />)
    expect(screen.getByRole('button', { name: 'Update' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Exit replay' }))
    expect(onExit).toHaveBeenCalled()
  })
  it('monthsAgoIso is calendar months back', () => {
    expect(monthsAgoIso(1, new Date(2026, 2, 14))).toBe('2026-02-14')
    expect(monthsAgoIso(12, new Date(2026, 0, 5))).toBe('2025-01-05')
    expect(monthsAgoIso(1, new Date(2026, 2, 31))).toBe('2026-02-28')
  })
})

describe('the More sheet door', () => {
  it('Bar replay shows only with a host door, and opens it', () => {
    const onOpenReplay = vi.fn(), onClose = vi.fn()
    const { rerender } = render(<MobileMoreSheet open onClose={onClose} sym="NVDA" />)
    expect(screen.queryByTestId('mobile-open-replay')).toBeNull()
    rerender(<MobileMoreSheet open onClose={onClose} sym="NVDA" onOpenReplay={onOpenReplay} replayActive />)
    fireEvent.click(screen.getByTestId('mobile-open-replay'))
    expect(onOpenReplay).toHaveBeenCalled()
    expect(onClose).toHaveBeenCalled()
  })
})
