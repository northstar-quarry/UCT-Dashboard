import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import VoiceInputButton from './VoiceInputButton'

// ── Shared mock helpers ─────────────────────────────────────────────────────

function installMediaRecorderMock() {
  const instances = []
  class MockMediaRecorder {
    constructor(stream) {
      this.stream = stream
      this.state = 'inactive'
      this.ondataavailable = null
      this.onstop = null
      this.onerror = null
      instances.push(this)
    }
    start() { this.state = 'recording' }
    stop() {
      this.state = 'inactive'
      if (this.ondataavailable) {
        this.ondataavailable({ data: new Blob(['FAKE_AUDIO'], { type: 'audio/webm' }) })
      }
      if (this.onstop) this.onstop()
    }
  }
  MockMediaRecorder.isTypeSupported = () => true
  globalThis.MediaRecorder = MockMediaRecorder
  globalThis.navigator.mediaDevices = {
    getUserMedia: vi.fn().mockResolvedValue({
      getTracks: () => [{ stop: vi.fn() }],
    }),
  }
  return instances
}

function installSpeechRecognitionMock() {
  class MockSR {
    constructor() {
      this.continuous = false
      this.interimResults = false
      this.lang = ''
      this.onresult = null
      this.onerror = null
      this.onend = null
    }
    start() { this._started = true }
    stop() { this._started = false; if (this.onend) this.onend() }
  }
  globalThis.SpeechRecognition = MockSR
}

// ── Tests ───────────────────────────────────────────────────────────────────

describe('VoiceInputButton', () => {
  let originalSR
  let originalMR
  let originalNav
  let originalFetch

  beforeEach(() => {
    originalSR = globalThis.SpeechRecognition
    originalMR = globalThis.MediaRecorder
    originalNav = globalThis.navigator.mediaDevices
    originalFetch = globalThis.fetch
  })

  afterEach(() => {
    globalThis.SpeechRecognition = originalSR
    globalThis.MediaRecorder = originalMR
    if (originalNav === undefined) {
      delete globalThis.navigator.mediaDevices
    } else {
      globalThis.navigator.mediaDevices = originalNav
    }
    globalThis.fetch = originalFetch
    vi.restoreAllMocks()
  })

  // ── Rendering / capability detection ──

  it('renders microphone button when SpeechRecognition supported (no MediaRecorder)', () => {
    installSpeechRecognitionMock()
    render(<VoiceInputButton onTranscript={() => {}} />)
    expect(screen.getByRole('button', { name: /voice/i })).toBeInTheDocument()
  })

  it('renders microphone button when MediaRecorder supported (no SpeechRecognition)', () => {
    installMediaRecorderMock()
    render(<VoiceInputButton onTranscript={() => {}} />)
    expect(screen.getByRole('button', { name: /voice/i })).toBeInTheDocument()
  })

  it('renders disabled state when neither API supported', () => {
    globalThis.SpeechRecognition = undefined
    globalThis.MediaRecorder = undefined
    render(<VoiceInputButton onTranscript={() => {}} />)
    const btn = screen.getByRole('button', { name: /voice not supported/i })
    expect(btn).toBeDisabled()
  })

  it('clicking starts recording (Web Speech path)', async () => {
    installSpeechRecognitionMock()
    globalThis.MediaRecorder = undefined
    const user = userEvent.setup()
    render(<VoiceInputButton onTranscript={() => {}} />)
    const btn = screen.getByRole('button', { name: /voice/i })
    await user.click(btn)
    expect(screen.getByText(/listening/i)).toBeInTheDocument()
  })

  // ── Whisper path (primary) ──

  it('clicking starts MediaRecorder when available (Whisper path)', async () => {
    installMediaRecorderMock()
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ text: '' }),
    })
    const user = userEvent.setup()
    render(<VoiceInputButton onTranscript={() => {}} />)
    const btn = screen.getByRole('button', { name: /voice/i })
    await user.click(btn)
    expect(globalThis.navigator.mediaDevices.getUserMedia).toHaveBeenCalled()
  })

  it('stops recording and POSTs audio to /api/voice/transcribe, calls onTranscript with text', async () => {
    const recorders = installMediaRecorderMock()
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ text: 'add NVDA long at 142', seconds_billed: 3 }),
    })
    const onTranscript = vi.fn()
    const user = userEvent.setup()
    render(<VoiceInputButton onTranscript={onTranscript} />)
    const btn = screen.getByRole('button', { name: /voice/i })
    await user.click(btn) // start
    // Wait for MediaRecorder to be instantiated by the async getUserMedia
    await waitFor(() => expect(recorders.length).toBeGreaterThan(0))
    await user.click(btn) // stop → fires dataavailable + onstop → POST
    await waitFor(() =>
      expect(onTranscript).toHaveBeenCalledWith('add NVDA long at 142'),
    )
    expect(globalThis.fetch).toHaveBeenCalledWith(
      '/api/voice/transcribe',
      expect.objectContaining({ method: 'POST', credentials: 'include' }),
    )
  })

  it('sends cleanup=true in the form data by default', async () => {
    const recorders = installMediaRecorderMock()
    let sentForm = null
    globalThis.fetch = vi.fn().mockImplementation((url, opts) => {
      sentForm = opts.body
      return Promise.resolve({ ok: true, json: async () => ({ text: 'hi' }) })
    })
    const user = userEvent.setup()
    render(<VoiceInputButton onTranscript={vi.fn()} />)
    const btn = screen.getByRole('button', { name: /voice/i })
    await user.click(btn)
    await waitFor(() => expect(recorders.length).toBeGreaterThan(0))
    await user.click(btn)
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalled())
    expect(sentForm.get('cleanup')).toBe('true')
  })

  it('omits cleanup when cleanup prop is false', async () => {
    const recorders = installMediaRecorderMock()
    let sentForm = null
    globalThis.fetch = vi.fn().mockImplementation((url, opts) => {
      sentForm = opts.body
      return Promise.resolve({ ok: true, json: async () => ({ text: 'hi' }) })
    })
    const user = userEvent.setup()
    render(<VoiceInputButton onTranscript={vi.fn()} cleanup={false} />)
    const btn = screen.getByRole('button', { name: /voice/i })
    await user.click(btn)
    await waitFor(() => expect(recorders.length).toBeGreaterThan(0))
    await user.click(btn)
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalled())
    expect(sentForm.get('cleanup')).toBe('false')
  })

  it('is one button and nothing else until it is used: no tip stands over what is being written', () => {
    localStorage.clear()
    installMediaRecorderMock()
    const { container } = render(<VoiceInputButton onTranscript={() => {}} />)
    expect(container.querySelectorAll('button')).toHaveLength(1)
    expect(container.textContent.replace(/@keyframes[^]*$/, '')).toBe('')
  })

  it('says so when nothing was heard, instead of falling silent', async () => {
    const recorders = installMediaRecorderMock()
    globalThis.fetch = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ text: '  ' }) })
    const onTranscript = vi.fn()
    const user = userEvent.setup()
    render(<VoiceInputButton onTranscript={onTranscript} />)
    const btn = screen.getByRole('button', { name: /voice/i })
    await user.click(btn)
    await waitFor(() => expect(recorders.length).toBeGreaterThan(0))
    await user.click(btn)
    expect((await screen.findByRole('alert')).textContent).toMatch(/No words were heard\. Nothing was added\./)
    expect(onTranscript).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it.each([['not-allowed', /Couldn't use the microphone/], ['no-speech', /No words were heard/], ['network', /couldn't turn that into text/], ['aborted', null]])(
    'the browser\'s own speech says why it stopped: %s', async (error, sentence) => {
      installSpeechRecognitionMock()
      globalThis.MediaRecorder = undefined
      const made = []
      const Speech = globalThis.SpeechRecognition
      globalThis.SpeechRecognition = class extends Speech { constructor() { super(); made.push(this) } }
      const user = userEvent.setup()
      render(<VoiceInputButton onTranscript={vi.fn()} />)
      await user.click(screen.getByRole('button', { name: 'Start voice input' }))
      act(() => { made[0].onerror({ error }) })
      if (sentence) expect(screen.getByRole('alert').textContent).toMatch(sentence)
      else expect(screen.queryByRole('alert'), 'the member stopped it').toBeNull()
    })
})
