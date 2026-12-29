// What is dictated, asked by a button beside the chat, and typed in the box are three things: none of them takes away another.
import { beforeEach, describe, it, expect, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'

const spoken = vi.hoisted(() => ({ say: null }))
vi.mock('./VoiceInputButton', () => ({ default: ({ onTranscript }) => { spoken.say = onTranscript; return null } }))
vi.mock('../hooks/useJ2CoachChat', () => ({ default: vi.fn() }))
vi.mock('../hooks/useJ2Playbook', () => ({ default: () => ({ stats: [] }) }))
let turned
vi.mock('../hooks/useCompassOff', () => ({ default: () => turned }))
vi.mock('../../../hooks/useRealtimeSession', () => ({ default: () => ({}) }))
import useJ2CoachChat from '../hooks/useJ2CoachChat'
import { forgetOutliving } from '../hooks/useOutliving'
import CompassChat, { CHAT_AWAY } from './CompassChat'

const send = vi.fn()
let hook
const chat = { current: null }
const open = (over = {}) => {
  hook = {
    messages: [], status: { enabled: true, rate_limit_remaining: 200, onboarded: true }, isLoading: false, error: null, isStreaming: false,
    streamingTokens: '', pendingAction: null, isOnboarding: false, needsOnboarding: false, send, refresh: vi.fn(), ...over,
  }
  useJ2CoachChat.mockImplementation(() => hook)
  return render(<CompassChat accountId="acc1" ref={chat} />)
}
const box = () => screen.getByRole('textbox', { name: 'Message Compass' })
const type = (value) => fireEvent.change(box(), { target: { value } })
const say = (words) => act(async () => { spoken.say(words) })
const ask = async (words) => { let why; await act(async () => { why = await chat.current.ask(words) }); return why }
beforeEach(() => { forgetOutliving(); localStorage.clear(); send.mockReset().mockResolvedValue(undefined); turned = { off: false, openSettings: null } })

describe('dictated words', () => {
  it('go behind what is typed already', async () => {
    open()
    await say('How am I doing?')
    expect(box()).toHaveValue('How am I doing?')
    await say('And this month?')
    expect(box()).toHaveValue('How am I doing? And this month?')
    expect(send).not.toHaveBeenCalled()
  })
  it('sent right away, for a member who chose that, they leave what is typed in the box', async () => {
    localStorage.setItem('compassVoiceAutoSubmit', 'true')
    open(); type('Half a question')
    await say('How am I doing?')
    expect(send).toHaveBeenCalledWith('How am I doing?')
    expect(box()).toHaveValue('Half a question')
  })
  it('that can not be sent now, because Compass is answering, stand in the box', async () => {
    localStorage.setItem('compassVoiceAutoSubmit', 'true')
    open({ isStreaming: true })
    await say('How am I doing?')
    expect(send).not.toHaveBeenCalled()
    expect(box()).toHaveValue('How am I doing?')
  })
})

describe('what is half typed', () => {
  it('is there again when the chat is opened again, and never in another account’s chat', () => {
    const first = open(); type('Half a question')
    first.unmount()
    const again = open()
    expect(box()).toHaveValue('Half a question')
    again.unmount()
    render(<CompassChat accountId="acc2" />)
    expect(box()).toHaveValue('')
  })
})

describe('a question from a button beside the chat', () => {
  it('leaves what is typed in the box; a message that is sent empties it', async () => {
    open(); type('Half a question')
    expect(await ask('Let us go through it.')).toBeNull()
    expect(send).toHaveBeenCalledWith('Let us go through it.')
    expect(box()).toHaveValue('Half a question')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    expect(send).toHaveBeenLastCalledWith('Half a question')
    expect(box()).toHaveValue('')
  })
  it.each([
    ['while Compass answers', { isStreaming: true }, 'Compass is still answering. Try again when it has finished.'],
    ['at the limit of the day', { status: { enabled: true, rate_limit_remaining: 0 } }, 'Daily limit reached. You can write again after midnight, New York time.'],
    ['when the chat is away', { status: { enabled: false } }, CHAT_AWAY],
  ])('that can not be put %s says why', async (_, over, words) => {
    open(over)
    expect(await ask('Let us go through it.')).toBe(words)
    expect(send).not.toHaveBeenCalled()
  })
  it('says that Compass is turned off for the account', async () => {
    turned = { off: true, openSettings: null }
    open()
    expect(await ask('Let us go through it.')).toBe('Compass is turned off for this account.')
  })
})
