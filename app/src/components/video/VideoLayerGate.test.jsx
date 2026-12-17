import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, act, cleanup } from '@testing-library/react'

const idle = vi.hoisted(() => ({ warm: false }))
vi.mock('./GlobalVideoLayer', () => ({ default: () => <div data-testid="player" /> }))
vi.mock('../../pages/desk/useYouTubeApi', () => ({ useAfterFirstPaintIdle: () => idle.warm }))

let Gate, store
beforeEach(async () => {
  vi.resetModules(); idle.warm = false
  store = await import('./videoStore')
  Gate = (await import('./VideoLayerGate')).default
})
afterEach(() => cleanup())

describe('the global player loads when it can be needed', () => {
  it('not while the page is still painting', async () => {
    render(<Gate />)
    await act(async () => { await new Promise((r) => setTimeout(r, 20)) })
    expect(screen.queryByTestId('player')).toBe(null)
  })
  it('once the page is idle, before any video opens', async () => {
    idle.warm = true
    render(<Gate />)
    expect(await screen.findByTestId('player')).toBeTruthy()
  })
  it('at once when a video opens, and it stays after the video closes', async () => {
    render(<Gate />)
    act(() => store.play([{ id: 1, youtube_id: 'x' }], 0))
    expect(await screen.findByTestId('player')).toBeTruthy()
    act(() => store.close())
    expect(screen.getByTestId('player')).toBeTruthy()
  })
})
