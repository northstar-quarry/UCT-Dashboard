import { beforeEach, describe, it, expect, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { SWRConfig } from 'swr'
import { buildTrackRecordUrl } from '../../lib/trackRecordLink'
import TrackRecordShareCard from './TrackRecordShareCard'

let state      // what the server holds
let fails      // the methods it refuses
const sent = []
beforeEach(() => {
  state = { enabled: true, token: 'tok-1' }
  fails = []
  sent.length = 0
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn().mockResolvedValue() }, configurable: true })
  globalThis.fetch = vi.fn(async (_, opts) => {
    const method = opts?.method || 'GET'
    sent.push(method)
    if (fails.includes(method)) return { ok: false, status: 500, json: async () => ({ detail: 'boom' }) }
    if (method === 'POST') state = { enabled: true, token: 'tok-2' }
    if (method === 'DELETE') state = { enabled: false, token: null }
    return { ok: true, json: async () => state }
  })
})
const open = async () => {
  render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><TrackRecordShareCard /></SWRConfig>)
  await waitFor(() => expect(screen.queryByText('Loading')).toBeNull())
}
const link = () => screen.queryByRole('textbox', { name: 'Public track record URL' })?.value ?? null
const choose = (name) => {
  fireEvent.click(screen.getByRole('button', { name: 'Options for the public link' }))
  fireEvent.click(screen.getByRole('menuitem', { name }))
}

describe('TrackRecordShareCard', () => {
  it('says what the page shows before it is made, and makes it when asked', async () => {
    state = { enabled: false, token: null }
    await open()
    expect(screen.getByText(/the figures of your share trades, their P&L in dollars, the equity line and the latest of them\. Your option trades, your email and your accounts are never on it\./)).toBeInTheDocument()
    expect(link()).toBeNull()
    fireEvent.click(await screen.findByRole('button', { name: 'Create my public link' }))
    await waitFor(() => expect(link()).toBe(buildTrackRecordUrl('tok-2')))
  })

  it('has the link to copy and to open', async () => {
    await open()
    await waitFor(() => expect(link()).toBe(buildTrackRecordUrl('tok-1')))
    expect(screen.getByRole('link', { name: 'Open' })).toHaveAttribute('href', buildTrackRecordUrl('tok-1'))
    fireEvent.click(screen.getByRole('button', { name: 'Copy link' }))
    expect(await screen.findByText('Link copied.')).toBeInTheDocument()
    expect(navigator.clipboard.writeText).toHaveBeenCalledWith(buildTrackRecordUrl('tok-1'))
    navigator.clipboard.writeText.mockRejectedValue(new Error('denied'))
    fireEvent.click(screen.getByRole('button', { name: 'Copy link' }))
    expect(await screen.findByText('Your browser did not let us copy it. Copy the link in the field.')).toBeInTheDocument()
  })

  it.each([['Make a new link', 'Make a new link?', 'Make a new link', 'POST', 'tok-2', 'New link made.'], ['Turn the page off', 'Turn the page off?', 'Turn it off', 'DELETE', null, 'The page is off.']])('"%s" asks first; no answer leaves the link as it is', async (item, title, yes, method, token, said) => {
    await open()
    await screen.findByRole('button', { name: 'Copy link' })
    choose(item)
    expect(within(screen.getByRole('dialog')).getByText(title)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(sent).toEqual(['GET'])
    choose(item)
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: yes }))
    expect(await screen.findByText(said)).toBeInTheDocument()
    expect(sent.filter((m) => m !== 'GET')).toEqual([method])
    expect(link()).toBe(token ? buildTrackRecordUrl(token) : null)
  })

  it.each([['Make a new link', 'Make a new link', 'POST', /^The new link could not be made\. The one you have still works\.$/], ['Turn the page off', 'Turn it off', 'DELETE', /^The page could not be turned off\. The link still works: try again\.$/]])('"%s" that did not work is said, and the link is still there', async (item, yes, method, why) => {
    fails = [method]
    await open()
    await screen.findByRole('button', { name: 'Copy link' })
    choose(item)
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: yes }))
    expect(await screen.findByText(why)).toBeInTheDocument()
    expect(link()).toBe(buildTrackRecordUrl('tok-1'))
  })

  it('a failed read offers no link to create: there may be one', async () => {
    fails = ['GET']
    await open()
    expect(await screen.findByText("Couldn't load your public link.")).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Create my public link' })).toBeNull()
    fails = []
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(link()).toBe(buildTrackRecordUrl('tok-1')))
  })
})
