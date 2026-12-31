import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import SendToDiscord from './SendToDiscord'

const shot = { blob: new Blob(['x'], { type: 'image/png' }), filename: 'uct-watchlist.png' }
const ME = { available: true, linked: true, name: 'Braczyy', avatar: null }
const PLACES = { in_server: true, channels: [{ id: '1', name: 'general', group: 'Chat', server: 'UCT' }, { id: '2', name: 'dev-chat', group: 'Team', server: 'UCT' }] }
let answers, calls
const reply = (body, status = 200) => ({ ok: status < 400, status, json: async () => body })

beforeEach(() => {
  localStorage.removeItem('uct-discord-share-channel')
  calls = []
  answers = { '/status': reply(ME), '/channels': reply(PLACES), '/send': reply({ sent: true, channel: 'dev-chat', url: 'https://discord.com/channels/9/2/3' }) }
  vi.stubGlobal('fetch', vi.fn(async (url, init) => { const p = url.replace('/api/discord-share', ''); calls.push([p, init]); return answers[p] }))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })
const chooser = () => screen.findByLabelText(/^Channel: /)
const openIt = async () => fireEvent.click(await screen.findByText('Send to Discord'))

describe('SendToDiscord', () => {
  it('draws nothing when the server is not set up', async () => {
    answers['/status'] = reply({ available: false, linked: false })
    const { container } = render(<SendToDiscord shot={shot} />)
    await waitFor(() => expect(calls.length).toBe(1))
    expect(container.innerHTML).toBe('')
  })

  it('sends the same picture to the picked channel, and starts there next time', async () => {
    const first = render(<SendToDiscord shot={shot} />)
    await openIt()
    expect((await chooser()).textContent).toBe('Choose a channel')      // the first post never goes somewhere they did not pick
    expect(screen.getByText('Send').disabled).toBe(true)
    fireEvent.click(await chooser())
    fireEvent.change(screen.getByLabelText('Find a channel'), { target: { value: '#dev' } })
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['# dev-chat'])
    fireEvent.keyDown(screen.getByLabelText('Find a channel'), { key: 'Enter' })
    expect(calls.some(([p]) => p === '/send')).toBe(false)               // Enter in the search picks, it does not send
    fireEvent.change(screen.getByLabelText('Message'), { target: { value: 'my list' } })
    fireEvent.click(screen.getByText('Send'))
    await screen.findByText(/Sent to #dev-chat/)
    const form = calls.find(([p]) => p === '/send')[1].body
    expect([form.get('channel_id'), form.get('message'), form.get('image').name]).toEqual(['2', 'my list', 'uct-watchlist.png'])
    first.unmount()
    render(<SendToDiscord shot={shot} />)
    await openIt()
    expect((await chooser()).textContent).toBe('# dev-chat')
  })

  it('shows Discord’s reason and lets them try again', async () => {
    localStorage.setItem('uct-discord-share-channel', '2')
    answers['/send'] = reply({ detail: 'This channel is in slow mode. Try again in 9 seconds.', code: 'slowmode' }, 429)
    render(<SendToDiscord shot={shot} />)
    await openIt()
    fireEvent.click(await screen.findByText('Send'))
    expect((await screen.findByRole('alert')).textContent).toMatch(/slow mode/)
    expect(screen.getByText('Send').disabled).toBe(false)
  })

  it('connects in a small window, then offers the channels', async () => {
    answers['/status'] = reply({ available: true, linked: false })
    const view = { open: vi.fn(() => ({ closed: false })) }
    render(<SendToDiscord shot={shot} view={view} />)
    await openIt()
    fireEvent.click(screen.getByText('Connect Discord'))
    expect(view.open.mock.calls[0][0]).toBe('/api/discord-share/connect')
    answers['/status'] = reply(ME)
    expect(await screen.findByLabelText(/^Channel: /, {}, { timeout: 4000 })).toBeTruthy()
  })

  it('typing is not a chart hotkey, Escape still gets out', async () => {
    const heard = []
    const on = (e) => heard.push(e.key)
    document.addEventListener('keydown', on)
    render(<SendToDiscord shot={shot} />)
    await openIt()
    const box = await screen.findByLabelText('Message')
    fireEvent.keyDown(box, { key: 'T' })
    fireEvent.keyDown(box, { key: 'Escape' })
    document.removeEventListener('keydown', on)
    expect(heard).toEqual(['Escape'])
  })

  it('says so when the bot is the one without the permission', async () => {
    answers['/channels'] = reply({ in_server: true, bot_blocked: true, channels: [] })
    render(<SendToDiscord shot={shot} />)
    await openIt()
    expect(await screen.findByText(/Manage Webhooks/)).toBeTruthy()
  })
})
