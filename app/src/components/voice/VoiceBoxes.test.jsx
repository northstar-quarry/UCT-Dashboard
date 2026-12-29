// The boxes over the Compass button: a live talk always has one with the way to end it, something read aloud has none, and the notice
// after a failure does what its buttons say for what failed.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { VoiceProvider, useVoice } from '../../context/VoiceContext'
import AudioPlayerBar from './AudioPlayerBar'
import VoiceBoxes from './VoiceBoxes'

const talk = {}
let voice
function Reach() { voice = useVoice(); return null }
const box = () => screen.queryByRole('group', { name: 'Talk with Compass' })
const show = () => render(<VoiceProvider><Reach /><VoiceBoxes {...talk} /><AudioPlayerBar /></VoiceProvider>)

beforeEach(() => {
  Object.assign(talk, { connect: vi.fn(), disconnect: vi.fn(async () => {}) })
  HTMLMediaElement.prototype.play = vi.fn().mockResolvedValue()
  HTMLMediaElement.prototype.pause = vi.fn()
  HTMLMediaElement.prototype.load = vi.fn()
})

describe('a live talk', () => {
  it('has its box from the first moment to the last, says how it stands, and ends there', () => {
    show()
    expect(box()).toBeNull()
    act(() => voice.beginRealtime('compass'))
    expect(box()).toHaveTextContent('Connecting…')
    act(() => voice.realtimeConnected({ sessionId: 's1' }))
    expect(box()).toHaveTextContent('Listening…')
    act(() => voice.realtimeAssistantPartial('You closed 9'))
    expect(box()).toHaveTextContent('Speaking…')
    act(() => voice.realtimeAssistantDone('You closed 9 breakouts.'))
    expect(box()).toHaveTextContent('Listening…')
    expect(box()).toHaveTextContent('UCT: You closed 9 breakouts.')
    fireEvent.click(screen.getByRole('button', { name: 'End the talk' }))
    expect(talk.disconnect).toHaveBeenCalledTimes(1)
  })
  it('that breaks off leaves one notice, not two boxes over each other; Try again ends what is left of it and starts anew', async () => {
    show()
    act(() => voice.beginRealtime('compass'))
    act(() => voice.realtimeConnected({ sessionId: 's1' }))
    act(() => voice.realtimeError('Connection dropped. Try again.'))
    expect(box()).toBeNull()
    expect(screen.getByRole('alert')).toHaveTextContent('The talk broke offConnection dropped.')
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })) })
    expect(talk.disconnect).toHaveBeenCalledTimes(1)
    expect(talk.connect).toHaveBeenCalledWith('compass')
  })
})

describe('something read aloud', () => {
  const fail = async (name) => {
    HTMLMediaElement.prototype.play = vi.fn().mockRejectedValue(new DOMException('The element has no supported sources.', name))
    await act(async () => { await voice.playUrl({ url: '/x.mp3', trackId: 't', trackLabel: 'Morning Wire' }) })
  }
  it('has no empty box over the page', async () => {
    const { container } = show()
    await act(async () => { await voice.playUrl({ url: '/x.mp3', trackId: 't', trackLabel: 'Morning Wire' }) })
    expect(box()).toBeNull()
    expect([...container.querySelectorAll('[class*="bubble"]')]).toEqual([])
    expect(await screen.findByRole('region', { name: 'Audio playback' })).toHaveTextContent('Morning Wire')   // its controls come with the first clip
  })
  it('that fails says so in words of ours; Try again reads it again and never opens the microphone; Dismiss closes it', async () => {
    show()
    const again = vi.fn()
    await fail('NotSupportedError')
    act(() => voice.registerReadAloud(again))
    expect(screen.getByRole('alert')).toHaveTextContent('Could not play Morning WireThe sound did not load. Check your connection and try again.')
    expect(screen.queryByRole('region')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(again).toHaveBeenCalledTimes(1)
    expect(talk.connect).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(voice.status).toBe('idle')
  })
  it('that the browser stopped plays with the press on Try again, also when there is no text to read again', async () => {
    show()
    await fail('NotAllowedError')
    expect(screen.getByRole('alert')).toHaveTextContent('Your browser stopped the sound.')
    HTMLMediaElement.prototype.play = vi.fn().mockResolvedValue()
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Try again' })) })
    expect(voice.status).toBe('playing')
  })
})
