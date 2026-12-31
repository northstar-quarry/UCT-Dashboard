/**
 * What a member said is never dropped without a word (wave 7 review I-4 for the Notebook editor; every microphone since
 * 2026-12-28: the open-position form, the Compass chat, "Why did you take it?", the day's notes, the chart's builder).
 *
 * ⚰️ THE DEFECT. On any non-OK `/api/voice/transcribe` (realistically the 429 of the monthly cap) the recorded audio was
 * thrown away and a NEW browser speech session started with no sentence; where that does not exist (Firefox) nothing
 * happened at all after the member spoke.
 *
 * THE CONTRACT: the sentence RENDERS (asserted as text on the page, never as state), naming the cause; the recording is
 * KEPT (Try again re-sends the same audio); the browser's own speech is a VISIBLE choice, never an automatic switch.
 */
import fs from 'node:fs'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import VoiceInputButton from './VoiceInputButton'

const AUDIO = 'FAKE_AUDIO_THE_MEMBER_SPOKE'

function installMediaRecorderMock({ micDenied = false } = {}) {
  class MockMediaRecorder {
    constructor(stream) { this.stream = stream; this.state = 'inactive' }
    start() { this.state = 'recording' }
    stop() {
      this.state = 'inactive'
      this.ondataavailable?.({ data: new Blob([AUDIO], { type: 'audio/webm' }) })
      this.onstop?.()
    }
  }
  globalThis.MediaRecorder = MockMediaRecorder
  globalThis.navigator.mediaDevices = {
    getUserMedia: micDenied
      ? vi.fn().mockRejectedValue(new Error('NotAllowedError'))
      : vi.fn().mockResolvedValue({ getTracks: () => [{ stop: vi.fn() }] }),
  }
}

const srStarts = []
function installSpeechRecognitionMock() {
  class MockSR {
    start() { srStarts.push(this) }
    stop() { this.onend?.() }
  }
  globalThis.SpeechRecognition = MockSR
}

const sentAudio = []
function answer(...responses) {
  let i = 0
  globalThis.fetch = vi.fn(async (url, opts) => {
    const file = opts?.body?.get?.('audio')
    sentAudio.push(file ? await file.text() : null)
    const r = responses[Math.min(i, responses.length - 1)]
    i += 1
    if (r instanceof Error) throw r
    return r
  })
}
const refused = (status, detail) => ({ ok: false, status, json: async () => ({ detail }) })
const heard = (text) => ({ ok: true, status: 200, json: async () => ({ text }) })

async function speakAndStop(user) {
  await user.click(screen.getByRole('button', { name: 'Start voice input' }))
  await user.click(await screen.findByRole('button', { name: 'Stop voice input' }))
}

describe('a failed dictation never drops the member\'s words silently', () => {
  let saved
  beforeEach(() => {
    saved = [globalThis.SpeechRecognition, globalThis.MediaRecorder, globalThis.navigator.mediaDevices, globalThis.fetch]
    srStarts.length = 0
    sentAudio.length = 0
  })
  afterEach(() => {
    ;[globalThis.SpeechRecognition, globalThis.MediaRecorder, globalThis.navigator.mediaDevices, globalThis.fetch] = saved
    vi.restoreAllMocks()
  })

  it('the monthly cap (429) SAYS so, keeps the recording, and does not switch to browser speech', async () => {
    installMediaRecorderMock()
    installSpeechRecognitionMock()
    answer(refused(429, 'monthly dictation cap reached'))
    const user = userEvent.setup()
    render(<VoiceInputButton onTranscript={vi.fn()} />)
    await speakAndStop(user)
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toMatch(/used this month's dictation/)
    expect(alert.textContent).toMatch(/Nothing was added\. Your recording is kept/)
    expect(srStarts).toHaveLength(0)                           // no automatic switch
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy()
  })

  it('Try again re-sends THE SAME recording, and the words land', async () => {
    installMediaRecorderMock()
    installSpeechRecognitionMock()
    answer(refused(503, 'OPENAI_API_KEY is not set'), heard('bought the dip'))
    const onTranscript = vi.fn()
    const user = userEvent.setup()
    render(<VoiceInputButton onTranscript={onTranscript} />)
    await speakAndStop(user)
    expect((await screen.findByRole('alert')).textContent).toMatch(/Couldn't transcribe that/)
    await user.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(onTranscript).toHaveBeenCalledWith('bought the dip'))
    expect(sentAudio).toEqual([AUDIO, AUDIO])                  // the kept blob, not a new one
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it.each([
    [refused(429, 'Rate limit exceeded: 60 per 1 minute'), /Too many dictations in a minute/],
    [refused(402, 'Voice requires a paid plan'), /isn't included in your plan/],
    [refused(400, 'voice features disabled in settings'), /Voice is turned off in your settings/],
    [new TypeError('Failed to fetch'), /Couldn't reach the server/],
  ])('names the cause: %#', async (response, sentence) => {
    installMediaRecorderMock()
    installSpeechRecognitionMock()
    answer(response)
    const user = userEvent.setup()
    render(<VoiceInputButton onTranscript={vi.fn()} />)
    await speakAndStop(user)
    const alert = await screen.findByRole('alert')
    expect(alert.textContent).toMatch(sentence)
    expect(alert.textContent).toMatch(/Your recording is kept/)
  })

  it('"Not now" to the question about AI: nothing failed, and the recording is kept', async () => {
    installMediaRecorderMock()
    installSpeechRecognitionMock()
    answer(refused(428, { code: 'ai_consent_required', providers: ['OpenAI'] }))
    const user = userEvent.setup()
    render(<VoiceInputButton onTranscript={vi.fn()} />)
    await speakAndStop(user)
    expect((await screen.findByRole('alert')).firstChild.textContent).toBe('Nothing was added. Your recording is kept.')
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy()
  })

  it('browser speech is a VISIBLE choice the member makes', async () => {
    installMediaRecorderMock()
    installSpeechRecognitionMock()
    answer(refused(429, 'monthly dictation cap reached'))
    const user = userEvent.setup()
    render(<VoiceInputButton onTranscript={vi.fn()} />)
    await speakAndStop(user)
    await screen.findByRole('alert')
    expect(srStarts).toHaveLength(0)
    await user.click(screen.getByRole('button', { name: 'Use browser speech' }))
    expect(srStarts).toHaveLength(1)
  })

  it('where there is NO browser speech (Firefox) the member still gets the sentence and Try again', async () => {
    installMediaRecorderMock()
    globalThis.SpeechRecognition = undefined
    answer(refused(429, 'monthly dictation cap reached'))
    const user = userEvent.setup()
    render(<VoiceInputButton onTranscript={vi.fn()} />)
    await speakAndStop(user)
    expect((await screen.findByRole('alert')).textContent).toMatch(/Your recording is kept/)
    expect(screen.queryByRole('button', { name: 'Use browser speech' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Try again' })).toBeTruthy()
  })

  it('Discard recording is the member\'s explicit choice, and then it is gone', async () => {
    installMediaRecorderMock()
    installSpeechRecognitionMock()
    answer(refused(500, 'boom'))
    const user = userEvent.setup()
    render(<VoiceInputButton onTranscript={vi.fn()} />)
    await speakAndStop(user)
    await screen.findByRole('alert')
    await user.click(screen.getByRole('button', { name: 'Discard recording' }))
    expect(screen.queryByRole('alert')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
  })

  // On a phone it lay over the Compass chat's field until "Dismiss" was found.
  it.each([
    ['a blocked microphone: there is nothing to keep, it goes', true, false],
    ['a recording that is kept: it stays, with its "Try again"', false, true],
  ])('when something else is touched: %s', async (_, micDenied, stays) => {
    installMediaRecorderMock({ micDenied })
    globalThis.SpeechRecognition = undefined
    answer(refused(500, 'boom'))
    const user = userEvent.setup()
    render(<><textarea aria-label="Message" /><VoiceInputButton onTranscript={vi.fn()} /></>)
    if (micDenied) await user.click(screen.getByRole('button', { name: 'Start voice input' }))
    else await speakAndStop(user)
    await user.click(await screen.findByRole('alert'))
    expect(screen.getByRole('alert'), 'a tap on the sentence itself changes nothing').toBeTruthy()
    await user.click(screen.getByRole('textbox', { name: 'Message' }))
    expect(Boolean(screen.queryByRole('alert'))).toBe(stays)
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveFocus()
  })

  it('a blocked microphone says so instead of doing nothing', async () => {
    installMediaRecorderMock({ micDenied: true })
    globalThis.SpeechRecognition = undefined
    const user = userEvent.setup()
    render(<VoiceInputButton onTranscript={vi.fn()} />)
    await user.click(screen.getByRole('button', { name: 'Start voice input' }))
    expect((await screen.findByRole('alert')).textContent).toMatch(/Couldn't use the microphone/)
  })

  it('in a bar that cuts off what hangs below it (the note\'s toolbar) the sentence stands under the microphone, against the window', async () => {
    installMediaRecorderMock({ micDenied: true })
    const user = userEvent.setup()
    const at = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({ left: 640, right: 668, top: 100, bottom: 128, width: 28, height: 28 })
    const { unmount } = render(<VoiceInputButton inBar onTranscript={vi.fn()} />)
    await user.click(screen.getByRole('button', { name: 'Start voice input' }))
    const said = await screen.findByRole('alert')
    expect([said.style.top, said.style.left]).toEqual(['132px', '640px'])
    expect(said.className).toMatch(/placed/)
    expect(fs.readFileSync('src/pages/journal-2-0/components/VoiceInputButton.module.css', 'utf8')).toMatch(/\.failed\.placed \{ position: fixed; \}/)
    unmount()
    render(<VoiceInputButton onTranscript={vi.fn()} />)       // anywhere else it hangs from the microphone, inside its window
    await user.click(screen.getByRole('button', { name: 'Start voice input' }))
    expect((await screen.findByRole('alert')).style.top).toBe('')
    at.mockRestore()
  })
})
