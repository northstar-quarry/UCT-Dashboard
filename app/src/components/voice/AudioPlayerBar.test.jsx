import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react'
import { VoiceProvider, useVoice } from '../../context/VoiceContext'
import AudioPlayerBar from './AudioPlayerBar'

function PlayHarness() {
  const voice = useVoice()
  return (
    <button
      onClick={() =>
        voice.playUrl({
          url: '/api/voice/tts/stream?token=x',
          trackId: 't1',
          trackLabel: 'Morning Wire',
        })
      }
    >
      go
    </button>
  )
}

// Harness exposing both a read-aloud start and the Realtime-session teardown,
// so we can reproduce a lingering voice session wiping an active read-aloud.
function OrphanHarness() {
  const voice = useVoice()
  return (
    <>
      <button
        onClick={() =>
          voice.playUrl({
            url: '/api/voice/tts/stream?token=x',
            trackId: 'catalysts-brief',
            trackLabel: 'Stock Catalysts brief',
          })
        }
      >
        read-aloud
      </button>
      <button onClick={() => voice.beginRealtime('global')}>rt-connect</button>
      <button onClick={() => voice.playStream({ stream: {} })}>rt-sound</button>
      <button onClick={() => voice.realtimeDisconnect()}>rt-disconnect</button>
      <output>{`${voice.mode} ${voice.status}`}</output>
    </>
  )
}

describe('AudioPlayerBar', () => {
  beforeEach(() => {
    // jsdom <audio> doesn't implement play/pause — stub them.
    HTMLMediaElement.prototype.play = vi.fn().mockResolvedValue()
    HTMLMediaElement.prototype.pause = vi.fn()
  })

  it('renders only a hidden <audio> when idle', () => {
    const { container } = render(
      <VoiceProvider><AudioPlayerBar /></VoiceProvider>
    )
    expect(container.querySelector('audio')).toBeTruthy()
    expect(screen.queryByRole('region')).toBeNull()
  })

  it('keeps the SAME <audio> node across idle→playing (no DOM swap)', async () => {
    // Regression: the element used to be rendered in two different tree
    // positions, so the idle→loading re-render removed it mid-play() and threw
    // "the play() request was interrupted because the media was removed from
    // the document". The node must be stable.
    const { container } = render(
      <VoiceProvider><AudioPlayerBar /><PlayHarness /></VoiceProvider>
    )
    const before = container.querySelector('audio')
    expect(before).toBeTruthy()

    fireEvent.click(screen.getByText('go'))
    await waitFor(() => expect(screen.queryByRole('region')).toBeTruthy())

    const after = container.querySelector('audio')
    expect(after).toBe(before) // exact same DOM node — not unmounted/recreated
    expect(HTMLMediaElement.prototype.play).toHaveBeenCalled()
  })

  it('shows seek bar, voice picker, and speed control while reading aloud', async () => {
    render(
      <VoiceProvider><AudioPlayerBar /><PlayHarness /></VoiceProvider>
    )
    fireEvent.click(screen.getByText('go'))
    await waitFor(() => expect(screen.queryByRole('region')).toBeTruthy())

    expect(screen.getByLabelText('Seek')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Reader voice: Verse' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Playback speed: 1×' }))
    fireEvent.click(screen.getByRole('option', { name: /1\.5×/ }))
    expect(screen.getByRole('button', { name: 'Playback speed: 1.5×' })).toBeTruthy()
    expect(screen.getByLabelText('Pause')).toBeTruthy() // playing → pause control
  })

  it('does NOT hide the player when a stale Realtime session tears down mid read-aloud', async () => {
    // Regression: read-aloud (mode 'a') + Realtime voice (mode 'c') share one
    // state machine and one <audio> element. A lingering Realtime session's
    // silence-timeout teardown dispatched c_disconnect, which reset the shared
    // state to idle — hiding the player bar while the read-aloud <audio> kept
    // playing. Result: bar gone, voice still talking, no way to stop it but to
    // close the tab. A Realtime teardown must leave an active read-aloud alone.
    render(
      <VoiceProvider><AudioPlayerBar /><OrphanHarness /></VoiceProvider>
    )
    fireEvent.click(screen.getByText('read-aloud'))
    await waitFor(() => expect(screen.queryByRole('region')).toBeTruthy())

    // A background Realtime session times out and disconnects.
    fireEvent.click(screen.getByText('rt-disconnect'))

    // The read-aloud player must still be on screen and controllable.
    expect(screen.queryByRole('region')).toBeTruthy()
    expect(screen.getByLabelText('Pause')).toBeTruthy()
  })

  it('a live talk has no player: its sound starts and it stays a talk, Space stays the page’s, and its end is an end', async () => {
    // The player came up for a talk too, and its Stop took the talk off the screen with the microphone still open.
    const { container } = render(
      <VoiceProvider><AudioPlayerBar /><OrphanHarness /></VoiceProvider>
    )
    const state = () => screen.getByRole('status').textContent
    fireEvent.click(screen.getByText('rt-connect'))
    fireEvent.click(screen.getByText('rt-sound'))
    await waitFor(() => expect(HTMLMediaElement.prototype.play).toHaveBeenCalled())
    expect(state()).toBe('c connecting')
    expect(screen.queryByRole('region')).toBeNull()
    expect(fireEvent.keyDown(document.body, { code: 'Space' })).toBe(true)
    fireEvent(container.querySelector('audio'), new Event('ended'))
    expect(state()).toBe('c connecting')

    fireEvent.click(screen.getByText('rt-disconnect'))
    expect(state()).toBe('null idle')
  })

  // While something was read aloud Space did nothing for anybody's button (2026-12-28).
  it('Space pauses and goes on; in a field, on a control the keyboard is on, or once it is used up, it stays theirs', async () => {
    render(<VoiceProvider><AudioPlayerBar /><OrphanHarness /><input aria-label="Notes" /></VoiceProvider>)
    const state = () => screen.getAllByRole('status').map((s) => s.textContent).find((t) => /^a /.test(t))
    const space = (el) => fireEvent.keyDown(el, { code: 'Space' })     // false = taken
    fireEvent.click(screen.getByText('read-aloud'))
    await waitFor(() => expect(state()).toBe('a playing'))
    expect(space(document.body)).toBe(false)
    expect(state()).toBe('a paused')
    expect(space(document.body)).toBe(false)
    await waitFor(() => expect(state()).toBe('a playing'))

    expect(space(screen.getByLabelText('Notes'))).toBe(true)
    const button = screen.getByText('rt-sound')
    button.focus()
    vi.spyOn(button, 'matches').mockImplementation((sel) => /button:focus-visible/.test(sel))
    expect(space(button)).toBe(true)
    const used = (e) => e.preventDefault()
    document.body.addEventListener('keydown', used)
    space(document.body)
    document.body.removeEventListener('keydown', used)
    expect(state()).toBe('a playing')
  })

  it('Stop while it is still loading is not a failure', async () => {
    let refuse
    HTMLMediaElement.prototype.play = vi.fn(() => new Promise((_, no) => { refuse = no }))
    render(<VoiceProvider><AudioPlayerBar /><OrphanHarness /></VoiceProvider>)
    fireEvent.click(screen.getByText('read-aloud'))
    fireEvent.click(screen.getByRole('button', { name: 'Stop' }))
    await act(async () => { refuse(new DOMException('The play() request was interrupted by a call to pause().', 'AbortError')) })
    expect(screen.getByRole('status').textContent).toBe('null idle')
    expect(screen.queryByRole('region')).toBeNull()
  })

  it('a clip that does not load is a failure, not the end of the clip: the notice has it, and the place it was left at is kept', async () => {
    localStorage.setItem('readaloud.pos.catalysts-brief', '42')
    HTMLMediaElement.prototype.play = vi.fn().mockRejectedValue(new DOMException('Failed to load because no supported source was found.', 'NotSupportedError'))
    const { container } = render(<VoiceProvider><AudioPlayerBar /><OrphanHarness /></VoiceProvider>)
    fireEvent.click(screen.getByText('read-aloud'))
    await act(async () => { fireEvent(container.querySelector('audio'), new Event('error')) })
    expect(screen.getByRole('status').textContent).toBe('a error')
    expect(screen.queryByRole('region')).toBeNull()
    expect(localStorage.getItem('readaloud.pos.catalysts-brief')).toBe('42')
    localStorage.clear()
  })
})
