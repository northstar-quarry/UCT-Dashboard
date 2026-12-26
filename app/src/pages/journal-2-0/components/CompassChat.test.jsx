import { afterEach, describe, it, expect, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen, act, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import CompassChat from './CompassChat'

vi.mock('../hooks/useJ2CoachChat', () => ({
  default: vi.fn(),
}))

import useJ2CoachChat from '../hooks/useJ2CoachChat'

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
    forget: vi.fn(),
    forgetAll: vi.fn(),
    startOnboarding: vi.fn(),
    skipOnboarding: vi.fn(),
    redoOnboarding: vi.fn(),
    refresh: vi.fn(),
    ...overrides,
  }
}

describe('CompassChat', () => {
  beforeEach(() => vi.clearAllMocks())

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

  it('hides panel when status.enabled is false', () => {
    useJ2CoachChat.mockReturnValue(_hookReturn({
      status: { enabled: false, rate_limit_remaining: 200, conversation_message_count: 0 },
    }))
    const { container } = render(<CompassChat accountId="acc1" />)
    expect(container.firstChild).toBeNull()
  })

  it('disables composer when rate-limit remaining is 0', () => {
    useJ2CoachChat.mockReturnValue(_hookReturn({
      status: { enabled: true, rate_limit_remaining: 0, conversation_message_count: 200 },
    }))
    render(<CompassChat accountId="acc1" />)
    expect(screen.getByText(/Daily limit reached/i)).toBeInTheDocument()
    const sendBtn = screen.getByRole('button', { name: /^Send$/ })
    expect(sendBtn).toBeDisabled()
  })

  it('renders Start Onboarding CTA when needsOnboarding is true', () => {
    useJ2CoachChat.mockReturnValue(_hookReturn({
      status: { enabled: true, rate_limit_remaining: 200, conversation_message_count: 0,
                onboarded: false, onboarding_mode: false },
      isOnboarding: false,
      needsOnboarding: true,
    }))
    render(<CompassChat accountId="acc1" />)
    expect(screen.getByRole('button', { name: /Start onboarding/i })).toBeInTheDocument()
  })

  it('clicking Start Onboarding calls startOnboarding', async () => {
    const startOnboarding = vi.fn()
    useJ2CoachChat.mockReturnValue(_hookReturn({
      status: { enabled: true, rate_limit_remaining: 200, conversation_message_count: 0,
                onboarded: false, onboarding_mode: false },
      needsOnboarding: true,
      startOnboarding,
    }))
    const user = userEvent.setup()
    render(<CompassChat accountId="acc1" />)
    await user.click(screen.getByRole('button', { name: /Start onboarding/i }))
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
