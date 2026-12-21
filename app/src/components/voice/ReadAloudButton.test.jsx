import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { VoiceProvider } from '../../context/VoiceContext'
import ReadAloudButton from './ReadAloudButton'
import { resetKnownConsent } from '../../lib/aiConsent'

function wrap(node) {
  return render(<VoiceProvider>{node}</VoiceProvider>)
}

describe('ReadAloudButton', () => {
  beforeEach(() => {
    resetKnownConsent()
    // Read-aloud asks GET /api/ai-consent before it prepares (hooks/useReadAloud.js, App Store 5.1.2(i)): this member has
    // already said yes. Answering it `{ token }` like every other URL read as "no yes on file" and left the click
    // waiting on a consent sheet this test never mounts.
    global.fetch = vi.fn(async (url) => (String(url).includes('/api/ai-consent')
      ? { ok: true, status: 200, json: () => Promise.resolve({ granted: true }) }
      : { ok: true, json: () => Promise.resolve({ token: 'tok123' }) }))
    global.URL.createObjectURL = vi.fn(() => 'blob:fake')
    // jsdom <audio> doesn't implement play/pause — stub them.
    HTMLMediaElement.prototype.play = vi.fn().mockResolvedValue()
    HTMLMediaElement.prototype.pause = vi.fn()
  })

  it('renders the read-aloud icon by default', () => {
    wrap(<ReadAloudButton trackId="t1" label="Test" textProvider={() => 'hi'} />)
    expect(screen.getByRole('button')).toBeTruthy()
  })

  it('fires a TTS prepare fetch on click', async () => {
    wrap(<ReadAloudButton trackId="t1" label="Test" textProvider={() => 'hello'} />)
    fireEvent.click(screen.getByRole('button'))
    await waitFor(() => {
      expect(fetch).toHaveBeenCalledWith(
        '/api/voice/tts/prepare',
        expect.objectContaining({ method: 'POST' })
      )
    })
  })

  it('does not fetch when textProvider returns empty', async () => {
    wrap(<ReadAloudButton trackId="t1" label="Test" textProvider={() => ''} />)
    fireEvent.click(screen.getByRole('button'))
    // microtask flush
    await Promise.resolve()
    expect(fetch).not.toHaveBeenCalled()
  })
})
