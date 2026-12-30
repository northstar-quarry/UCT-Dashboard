// The controls of what is read aloud are a file of their own, fetched with the first clip. When it cannot be fetched (offline, or
// the site was updated a moment ago) the voice still has its one button that matters.
import { useEffect } from 'react'
import { expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { VoiceProvider, useVoice } from '../../context/VoiceContext'
import AudioPlayerBar from './AudioPlayerBar'

vi.mock('./AudioControls', () => { throw new Error('Failed to fetch dynamically imported module: /assets/AudioControls-x.js') })

const now = {}
function Reach() { const voice = useVoice(); useEffect(() => { now.voice = voice }); return null }

it('what is read aloud can be stopped when its controls did not come', async () => {
  HTMLMediaElement.prototype.play = vi.fn().mockResolvedValue()
  HTMLMediaElement.prototype.pause = vi.fn()
  HTMLMediaElement.prototype.load = vi.fn()
  render(<VoiceProvider><Reach /><AudioPlayerBar /></VoiceProvider>)
  await act(async () => { await now.voice.playUrl({ url: '/x.mp3', trackId: 't', trackLabel: 'Morning Wire' }) })
  expect(now.voice.status).toBe('playing')
  fireEvent.click(await screen.findByRole('button', { name: 'Stop reading' }))
  expect(now.voice.status).toBe('idle')
  expect(screen.queryByRole('region', { name: 'Audio playback' })).toBeNull()
})
