import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest'
import { useEffect } from 'react'
import { fireEvent, render, screen, act, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import CompassChat, { CHAT_AWAY } from './CompassChat'

vi.mock('../hooks/useJ2CoachChat', () => ({
  default: vi.fn(),
}))
let playbook = []
vi.mock('../hooks/useJ2Playbook', () => ({ default: () => ({ stats: playbook }) }))
let turned
vi.mock('../hooks/useCompassOff', () => ({ default: (id) => (id === 'acc1' ? turned : { off: false, openSettings: null }) }))

const talk = {}
vi.mock('../../../hooks/useRealtimeSession', () => ({ default: () => talk }))

import useJ2CoachChat from '../hooks/useJ2CoachChat'
import { forgetOutliving } from '../hooks/useOutliving'
import { VoiceProvider, useVoice } from '../../../context/VoiceContext'

function _hookReturn(overrides = {}) {
  return {
    messages: [],
    status: { enabled: true, rate_limit_remaining: 200, conversation_message_count: 0,
              onboarded: false, onboarding_mode: false },
    isLoading: false,
    error: null,
    isStreaming: false,
    streamingTokens: '',
    pendingAction: null,
    isOnboarding: false,
    needsOnboarding: false,
    send: vi.fn(),
    confirm: vi.fn(),
    cancel: vi.fn(),
    forgetAll: vi.fn(),
    startOnboarding: vi.fn(),
    skipOnboarding: vi.fn(),
    redoOnboarding: vi.fn(),
    refresh: vi.fn(),
    ...overrides,
  }
}

beforeEach(forgetOutliving)

describe('CompassChat', () => {
  beforeEach(() => { vi.clearAllMocks(); playbook = []; turned = { off: false, openSettings: null } })

  it('says that older messages are not shown, only where there are some', () => {
    const messages = [{ id: 1, role: 'user', content: 'Why?' }]
    useJ2CoachChat.mockReturnValue(_hookReturn({ messages, hasMore: true }))
    const { rerender } = render(<CompassChat accountId="acc1" />)
    expect(screen.getByText('Only the latest messages are shown.')).toBeInTheDocument()
    useJ2CoachChat.mockReturnValue(_hookReturn({ messages }))
    rerender(<CompassChat accountId="acc1" />)
    expect(screen.queryByText('Only the latest messages are shown.')).toBeNull()
  })

  it('renders empty state with suggested prompts when no messages', () => {
    useJ2CoachChat.mockReturnValue(_hookReturn())
    render(<CompassChat accountId="acc1" />)
    expect(screen.getByText(/Compass is here/i)).toBeInTheDocument()
    expect(screen.getByText(/How am I doing this week/i)).toBeInTheDocument()
  })

  it('clicking a suggested prompt populates and submits', async () => {
    const send = vi.fn()
    useJ2CoachChat.mockReturnValue(_hookReturn({ send }))
    const user = userEvent.setup()
    render(<CompassChat accountId="acc1" />)
    await user.click(screen.getByRole('button', { name: /How am I doing this week/i }))
    expect(send).toHaveBeenCalledWith('How am I doing this week?')
  })

  it('typing + Send calls send', async () => {
    const send = vi.fn()
    useJ2CoachChat.mockReturnValue(_hookReturn({ send }))
    const user = userEvent.setup()
    render(<CompassChat accountId="acc1" />)
    const textarea = screen.getByRole('textbox')
    await user.type(textarea, 'Hi Compass')
    await user.click(screen.getByRole('button', { name: /^Send$/ }))
    expect(send).toHaveBeenCalledWith('Hi Compass')
  })

  it('renders pending-action card when pendingAction is set', () => {
    useJ2CoachChat.mockReturnValue(_hookReturn({
      pendingAction: {
        message_id: 'm1', tool_call_id: 'tc1', name: 'mute_setup',
        args: { setup_name: 'Pullback' },
        preview: { narration: 'Mute Pullback', contextual_warnings: [],
                   confirm_label: 'Mute setup', elevated: false },
      },
    }))
    render(<CompassChat accountId="acc1" />)
    expect(screen.getByText(/Compass wants to/i)).toBeInTheDocument()
    expect(screen.getByText(/Mute Pullback/i)).toBeInTheDocument()
  })

  it('turned off for the account: says so and leads to its switch, instead of a chat that cannot answer', () => {
    useJ2CoachChat.mockReturnValue(_hookReturn())      // the server's own status says only whether the site has the chat
    turned = { off: true, openSettings: null }
    const { container, unmount } = render(<CompassChat accountId="acc1" />)
    expect(container.textContent).toBe('Compass is turned off for this account. Turn it on in the menu at the top, under Account settings.')
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
    unmount()
    turned = { off: true, openSettings: vi.fn() }
    render(<CompassChat accountId="acc1" />)
    expect(screen.getByText('Compass is turned off for this account.')).toBeInTheDocument()
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Open Account settings'])
    fireEvent.click(screen.getByRole('button'))
    expect(turned.openSettings).toHaveBeenCalledTimes(1)
  })

  it('not available on the site: says that, and sends nobody to a switch that would not help', () => {
    useJ2CoachChat.mockReturnValue(_hookReturn({
      status: { enabled: false, rate_limit_remaining: 200, conversation_message_count: 0 },
    }))
    const { container } = render(<CompassChat accountId="acc1" />)
    expect(container.textContent).toBe(CHAT_AWAY)
    expect(CHAT_AWAY).toBe('The chat with Compass is not available right now.')
    expect(screen.queryByRole('textbox')).toBeNull()
    expect(screen.queryByRole('button')).toBeNull()
  })

  it('disables composer when rate-limit remaining is 0', () => {
    useJ2CoachChat.mockReturnValue(_hookReturn({
      status: { enabled: true, rate_limit_remaining: 0, conversation_message_count: 200 },
    }))
    render(<CompassChat accountId="acc1" />)
    expect(screen.getByText('Daily limit reached. You can write again after midnight, New York time.')).toBeInTheDocument()
    const sendBtn = screen.getByRole('button', { name: /^Send$/ })
    expect(sendBtn).toBeDisabled()
    expect(screen.getByLabelText('Message Compass')).toBeDisabled()
  })

  it.each([[200, null], [21, null], [20, '20 left today'], [1, '1 left today'], [undefined, null]])('with %s answers left it says %s, and never "Unlimited"', (left, words) => {
    useJ2CoachChat.mockReturnValue(_hookReturn({ status: { enabled: true, rate_limit_remaining: left } }))
    const { container } = render(<CompassChat accountId="acc1" />)
    expect(container.textContent.match(/\d+ left today/)?.[0] ?? null).toBe(words)
    expect(container.textContent).not.toMatch(/unlimited/i)
    expect(screen.getByLabelText('Message Compass')).toBeEnabled()
  })

  it('has one microphone, one Send button and one short line about advice', () => {
    useJ2CoachChat.mockReturnValue(_hookReturn({ messages: [{ id: 'm1', role: 'assistant', content: 'Hello.' }] }))
    render(<CompassChat accountId="acc1" />)
    expect(screen.getAllByRole('button').map((b) => b.getAttribute('aria-label') || b.textContent)).toEqual(['Options for the chat', expect.stringMatching(/voice|dictat|speak|micro/i), 'Send'])
    expect(screen.getAllByText('Compass is a coach for learning, not financial advice.')).toHaveLength(1)
  })

  it('a starter question names two setups only where the member has them', async () => {
    const send = vi.fn()
    useJ2CoachChat.mockReturnValue(_hookReturn({ send }))
    playbook = [{ setup: 'VCP', tradeCount: 3 }]
    const { unmount } = render(<CompassChat accountId="acc1" />)
    expect(screen.queryByRole('button', { name: /Compare my/ })).toBeNull()
    unmount()
    playbook = [{ setup: 'VCP', tradeCount: 3 }, { setup: 'Pullback', tradeCount: 30 }, { setup: '', tradeCount: 90 }, { setup: 'Flag', tradeCount: 9 }]
    render(<CompassChat accountId="acc1" />)
    await userEvent.setup().click(screen.getByRole('button', { name: 'Compare my Pullback and Flag trades' }))
    expect(send).toHaveBeenCalledWith('Compare my Pullback and Flag trades')
  })

  it('words that were not sent come back into the box; words that were sent do not', async () => {
    const send = vi.fn().mockResolvedValueOnce(false).mockResolvedValueOnce(true)
    useJ2CoachChat.mockReturnValue(_hookReturn({ send }))
    const user = userEvent.setup()
    render(<CompassChat accountId="acc1" />)
    const box = screen.getByLabelText('Message Compass')
    await user.type(box, 'My long question')
    await user.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(box).toHaveValue('My long question'))
    await user.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2))
    expect(box).toHaveValue('')
  })

  it('while an answer is on its way the member’s own words stay on screen, and it says that it is thinking', () => {
    useJ2CoachChat.mockReturnValue(_hookReturn({ isStreaming: true, sent: 'Why did I lose?' }))
    const { rerender } = render(<CompassChat accountId="acc1" />)
    expect(screen.getByText('Why did I lose?')).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Compass is thinking…')
    useJ2CoachChat.mockReturnValue(_hookReturn({ isStreaming: true, sent: 'Why did I lose?', streamingTokens: 'You chased' }))
    rerender(<CompassChat accountId="acc1" />)
    expect(screen.getByRole('status')).toHaveTextContent('Compass is writing…')
    expect(screen.getByText('You chased')).toBeInTheDocument()
  })

  it('what went wrong with a message is said over the box, in the words the hook gives', () => {
    useJ2CoachChat.mockReturnValue(_hookReturn({ error: 'Compass did not answer. Your message is back in the box.' }))
    render(<CompassChat accountId="acc1" />)
    expect(screen.getByRole('alert')).toHaveTextContent('Compass did not answer. Your message is back in the box.')
  })

  it('a button beside the chat can put a question to it', async () => {
    const send = vi.fn()
    useJ2CoachChat.mockReturnValue(_hookReturn({ send }))
    const chat = { current: null }
    render(<CompassChat accountId="acc1" ref={chat} />)
    await act(async () => { await chat.current.ask('Tell me about today') })
    expect(send).toHaveBeenCalledWith('Tell me about today')
  })

  it('offers the interview when needsOnboarding is true, with a way past it and no starter questions beside it', () => {
    useJ2CoachChat.mockReturnValue(_hookReturn({
      status: { enabled: true, rate_limit_remaining: 200, conversation_message_count: 0,
                onboarded: false, onboarding_mode: false },
      isOnboarding: false,
      needsOnboarding: true,
    }))
    render(<CompassChat accountId="acc1" />)
    expect(screen.getByRole('button', { name: 'Start the interview' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Skip it' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /How am I doing/ })).toBeNull()
  })

  it('a skip that did not work is said', async () => {
    useJ2CoachChat.mockReturnValue(_hookReturn({ needsOnboarding: true, skipOnboarding: vi.fn().mockResolvedValue(false) }))
    render(<CompassChat accountId="acc1" />)
    await userEvent.setup().click(screen.getByRole('button', { name: 'Skip it' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('The interview could not be skipped. Try again.')
  })

  it('clicking "Start the interview" calls startOnboarding', async () => {
    const startOnboarding = vi.fn()
    useJ2CoachChat.mockReturnValue(_hookReturn({
      status: { enabled: true, rate_limit_remaining: 200, conversation_message_count: 0,
                onboarded: false, onboarding_mode: false },
      needsOnboarding: true,
      startOnboarding,
    }))
    const user = userEvent.setup()
    render(<CompassChat accountId="acc1" />)
    await user.click(screen.getByRole('button', { name: 'Start the interview' }))
    expect(startOnboarding).toHaveBeenCalled()
  })

  it('renders onboarding progress header when isOnboarding is true', () => {
    useJ2CoachChat.mockReturnValue(_hookReturn({
      isOnboarding: true,
      messages: [
        { id: 'm1', role: 'assistant', content: 'Question 1?' },
      ],
    }))
    render(<CompassChat accountId="acc1" />)
    expect(screen.getByText(/Onboarding interview/i)).toBeInTheDocument()
  })

  it('hides BEGIN_ONBOARDING_INTERVIEW sentinel messages', () => {
    useJ2CoachChat.mockReturnValue(_hookReturn({
      messages: [
        { id: 'm0', role: 'user', content: '[BEGIN_ONBOARDING_INTERVIEW]' },
        { id: 'm1', role: 'assistant', content: 'Welcome!' },
      ],
    }))
    render(<CompassChat accountId="acc1" />)
    expect(screen.queryByText(/BEGIN_ONBOARDING_INTERVIEW/)).not.toBeInTheDocument()
    expect(screen.getByText(/Welcome!/)).toBeInTheDocument()
  })

  // QA pass 1 (2026-12-20): a touch screen (no hover) has no Cmd key, so the composer drops the shortcut hint there.
  it('the composer hint names Cmd+Enter only where there is a pointer to hover with', () => {
    useJ2CoachChat.mockReturnValue(_hookReturn())
    const real = window.matchMedia
    const at = (noHover) => (q) => ({ matches: noHover && /hover:\s*none/.test(q), media: q, onchange: null,
      addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent() { return false } })
    try {
      window.matchMedia = at(false)
      const { unmount } = render(<CompassChat accountId="acc1" />)
      expect(screen.getByLabelText('Message Compass').getAttribute('placeholder')).toBe('Type to Compass… (Ctrl+Enter to send)')
      unmount()
      window.matchMedia = at(true)
      render(<CompassChat accountId="acc1" />)
      expect(screen.getByLabelText('Message Compass').getAttribute('placeholder')).toBe('Type to Compass…')
    } finally {
      window.matchMedia = real
    }
  })

  // Lane Y5 (X9): an iPad WITH a hardware keyboard gets the hint back once it has typed a key a soft keyboard cannot send.
  it('a touch screen with a hardware keyboard shows the Cmd+Enter hint again', async () => {
    const { installHardwareKeyboardDetect, __resetHardwareKeyboardForTest } = await import('../../../lib/hardwareKeyboard')
    useJ2CoachChat.mockReturnValue(_hookReturn())
    const real = window.matchMedia
    window.matchMedia = (q) => ({ matches: /hover:\s*none/.test(q), media: q, onchange: null,
      addListener() {}, removeListener() {}, addEventListener() {}, removeEventListener() {}, dispatchEvent() { return false } })
    try {
      installHardwareKeyboardDetect()
      render(<CompassChat accountId="acc1" />)
      expect(screen.getByLabelText('Message Compass').getAttribute('placeholder')).toBe('Type to Compass…')
      await act(async () => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', bubbles: true })) })
      // The hook reads <html data-hw-keyboard> through a MutationObserver (its records arrive as a microtask).
      await waitFor(() => expect(screen.getByLabelText('Message Compass').getAttribute('placeholder')).toBe('Type to Compass… (Ctrl+Enter to send)'))
    } finally {
      window.matchMedia = real
      __resetHardwareKeyboardForTest()
    }
  })
})

describe('the end of the conversation stays in view', () => {
  // jsdom lays nothing out: the box is 300 tall and its content as tall as `tall` says.
  let tall = 900
  const box = (c) => [...c.querySelectorAll('div')].find((n) => n.style.overflowY === 'auto')
  const say = (over) => useJ2CoachChat.mockReturnValue(_hookReturn(over))
  const m = (n) => Array.from({ length: n }, (_, i) => ({ id: `m${i}`, role: i % 2 ? 'assistant' : 'user', content: `line ${i}` }))
  beforeEach(() => {
    tall = 900
    vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(() => tall)
    vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(() => 300)
  })
  afterEach(() => vi.restoreAllMocks())
  const scrollTo = (el, y) => { el.scrollTop = y; fireEvent.scroll(el) }

  it('opens on the newest message, and a long answer is followed', () => {
    say({ messages: m(4) })
    const { container, rerender } = render(<CompassChat accountId="acc1" />)
    expect(box(container).scrollTop).toBe(900)
    scrollTo(box(container), 600); tall = 1600; say({ messages: m(5) }); rerender(<CompassChat accountId="acc1" />)
    expect(box(container).scrollTop).toBe(1600)
  })
  it('a member reading further up is left there, until they send something', async () => {
    say({ messages: m(4) })
    const { container, rerender } = render(<CompassChat accountId="acc1" />)
    scrollTo(box(container), 100); tall = 1200; say({ messages: m(5) }); rerender(<CompassChat accountId="acc1" />)
    expect(box(container).scrollTop).toBe(100)
    const user = userEvent.setup()
    await user.type(screen.getByRole('textbox'), 'And tomorrow?'); await user.click(screen.getByRole('button', { name: /^Send$/ }))
    tall = 1300; say({ messages: m(6) }); rerender(<CompassChat accountId="acc1" />)
    expect(box(container).scrollTop).toBe(1300)
  })
  it('a question that needs an answer is always brought into view, with its buttons', () => {
    say({ messages: m(4) })
    const { container, rerender } = render(<CompassChat accountId="acc1" />)
    scrollTo(box(container), 100); tall = 1100
    say({ messages: m(4), pendingAction: { message_id: 'm', tool_call_id: 't', name: 'x', preview: { narration: 'Raise the limit', confirm_label: 'Raise it', elevated: true } } })
    rerender(<CompassChat accountId="acc1" />)
    expect(box(container).scrollTop).toBe(1100)
    expect(screen.getByRole('button', { name: 'Raise it' })).toHaveAttribute('data-main', 'danger')
    expect(screen.getByRole('button', { name: 'Not now' })).toBeInTheDocument()
  })
  it('the starter questions are not scrolled past', () => {
    say({})
    const { container } = render(<CompassChat accountId="acc1" />)
    expect(box(container).scrollTop).toBe(0)
  })
})

describe('what cannot be taken back asks first', () => {
  const MESSAGES = [{ id: 'm1', role: 'user', content: 'Hi' }, { id: 'm2', role: 'assistant', content: 'Hello.' }]
  const choose = async (user, name) => {
    await user.click(screen.getByRole('button', { name: 'Options for the chat' }))
    await user.click(screen.getByRole('menuitem', { name }))
  }
  beforeEach(() => { vi.clearAllMocks() })

  it('Clear conversation: Cancel keeps it, the answer clears it', async () => {
    const forgetAll = vi.fn().mockResolvedValue(true)
    useJ2CoachChat.mockReturnValue(_hookReturn({ messages: MESSAGES, forgetAll }))
    const user = userEvent.setup()
    render(<CompassChat accountId="acc1" />)
    await choose(user, 'Clear conversation')
    expect(screen.getByRole('dialog')).toHaveTextContent('Clear this conversation?')
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(forgetAll).not.toHaveBeenCalled()
    await choose(user, 'Clear conversation')
    await user.click(screen.getByRole('button', { name: 'Clear conversation' }))
    await waitFor(() => expect(forgetAll).toHaveBeenCalledTimes(1))
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('a conversation that could not be cleared is said', async () => {
    useJ2CoachChat.mockReturnValue(_hookReturn({ messages: MESSAGES, forgetAll: vi.fn().mockResolvedValue(false) }))
    const user = userEvent.setup()
    render(<CompassChat accountId="acc1" />)
    await choose(user, 'Clear conversation')
    await user.click(screen.getByRole('button', { name: 'Clear conversation' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('The conversation could not be cleared. Try again.')
  })

  it('Do the interview again is offered to a member who did it, and asks', async () => {
    const redoOnboarding = vi.fn()
    useJ2CoachChat.mockReturnValue(_hookReturn({ status: { enabled: true, onboarded: true }, redoOnboarding }))
    const user = userEvent.setup()
    render(<CompassChat accountId="acc1" />)
    await choose(user, 'Do the interview again')
    expect(redoOnboarding).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog')).toHaveTextContent('Do the interview again?')
    await user.click(screen.getByRole('button', { name: 'Start the interview' }))
    await waitFor(() => expect(redoOnboarding).toHaveBeenCalledTimes(1))
  })

  it('neither is offered where there is nothing to clear or to do again', async () => {
    useJ2CoachChat.mockReturnValue(_hookReturn())
    const user = userEvent.setup()
    render(<CompassChat accountId="acc1" />)
    await user.click(screen.getByRole('button', { name: 'Options for the chat' }))
    expect(screen.queryAllByRole('menuitem')).toEqual([])
    expect(screen.getAllByRole('menuitemcheckbox').map((m) => m.textContent.replace('✓', ''))).toEqual(['Speak replies aloud', 'Send what I dictate right away'])
  })
})

describe('answers read aloud', () => {
  const speak = vi.fn()
  const said = () => speak.mock.calls.map(([u]) => u.text)
  const say = (...messages) => useJ2CoachChat.mockReturnValue(_hookReturn({ messages }))
  const old = { id: 'a1', role: 'assistant', content: 'An **old** answer' }
  beforeEach(() => {
    speak.mockClear()
    localStorage.clear()
    vi.stubGlobal('speechSynthesis', { speak, cancel: vi.fn() })
    vi.stubGlobal('SpeechSynthesisUtterance', class { constructor(text) { this.text = text } })
  })
  afterEach(() => { vi.unstubAllGlobals(); localStorage.clear() })

  it('a new answer is read, without its marks; what was there before is not', () => {
    localStorage.setItem('compassTtsEnabled', 'true')
    say(old)
    const { rerender } = render(<CompassChat accountId="acc1" />)
    expect(said()).toEqual([])
    say(old, { id: 'u1', role: 'user', content: 'And now?' }, { id: 'a2', role: 'assistant', content: '**Size down.** Wait for `9:45`.' })
    rerender(<CompassChat accountId="acc1" />)
    expect(said()).toEqual(['Size down. Wait for 9:45.'])
    rerender(<CompassChat accountId="acc1" />)
    expect(said()).toHaveLength(1)
  })

  it('turning it on does not read the answer that is already there', async () => {
    say(old)
    const user = userEvent.setup()
    render(<CompassChat accountId="acc1" />)
    await user.click(screen.getByRole('button', { name: 'Options for the chat' }))
    await user.click(screen.getByRole('menuitemcheckbox', { name: 'Speak replies aloud' }))
    expect(said()).toEqual([])
    expect(localStorage.getItem('compassTtsEnabled')).toBe('true')
  })
})

describe('CompassChat during a call', () => {
  let voice, looks
  function Reach({ take }) { const now = useVoice(); useEffect(() => { take(now) }); return null }
  const start = () => {
    const refresh = vi.fn()
    useJ2CoachChat.mockReturnValue(_hookReturn({ refresh }))
    render(<VoiceProvider><Reach take={(now) => { voice = now }} /><CompassChat accountId="acc1" /></VoiceProvider>)
    act(() => voice.beginRealtime('compass'))
    return refresh
  }
  const onPage = () => document.documentElement.hasAttribute('data-call-on-page')
  beforeEach(() => {
    vi.useFakeTimers()
    Object.assign(talk, { connect: vi.fn(), disconnect: vi.fn(async () => {}) })
    looks = []
    vi.stubGlobal('IntersectionObserver', class { constructor(fn) { looks.push(fn) } observe() {} disconnect() {} })
  })
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); document.documentElement.removeAttribute('data-call-on-page') })

  it('says how it stands, shows what is said, and ends there', () => {
    start()
    const line = () => screen.getByRole('button', { name: 'End the call' }).parentElement
    expect(line()).toHaveTextContent('Calling Compass…')
    act(() => voice.realtimeConnected({ sessionId: 's1' }))
    expect(line()).toHaveTextContent('Compass is listening…')
    act(() => voice.realtimeUserTurn('How did my breakouts do?'))
    act(() => voice.realtimeAssistantPartial('You closed 9'))
    expect(line()).toHaveTextContent('Compass is speaking…')
    expect(screen.getByText('How did my breakouts do?')).toBeInTheDocument()
    expect(screen.getByText('You closed 9')).toBeInTheDocument()
    expect(screen.queryByText('Compass is here.')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'End the call' }))
    expect(talk.disconnect).toHaveBeenCalledTimes(1)
  })
  it('the floating box stays away while this line is on screen, and comes back when it is not', () => {
    start()
    act(() => looks[0]([{ isIntersecting: true }]))
    expect(onPage()).toBe(true)
    act(() => looks[0]([{ isIntersecting: false }]))
    expect(onPage()).toBe(false)
    act(() => looks[0]([{ isIntersecting: true }]))
    act(() => voice.realtimeDisconnect())
    expect(onPage()).toBe(false)
  })
  it('after it has ended the conversation is read again, for the note the server writes of it', () => {
    const refresh = start()
    act(() => { vi.advanceTimersByTime(5000) })
    expect(refresh).not.toHaveBeenCalled()
    act(() => voice.realtimeDisconnect())
    act(() => { vi.advanceTimersByTime(5000) })
    expect(refresh).toHaveBeenCalledTimes(2)
  })
})

describe('CompassChat when the earlier messages do not load', () => {
  it('says so in words with Try again, never the status code', async () => {
    const refresh = vi.fn()
    useJ2CoachChat.mockReturnValue(_hookReturn({ loadError: new Error('429'), refresh }))
    render(<CompassChat accountId="acc1" />)
    expect(screen.getByText("Couldn't load your earlier messages.")).toBeInTheDocument()
    expect(document.body.textContent).not.toMatch(/429/)
    await userEvent.setup().click(screen.getByRole('button', { name: 'Try again' }))
    expect(refresh).toHaveBeenCalledTimes(1)
  })
})
