import { beforeEach, describe, it, expect, vi } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { SWRConfig } from 'swr'
import { buildTrackRecordUrl } from '../../lib/trackRecordLink'
import TrackRecordShareCard from './TrackRecordShareCard'

let state      // what the server holds
let fails      // the methods it refuses
const sent = []
const asked = []     // what stood behind the address
beforeEach(() => {
  state = { enabled: true, token: 'tok-1', options: true }
  fails = []
  sent.length = 0
  asked.length = 0
  Object.defineProperty(navigator, 'clipboard', { value: { writeText: vi.fn().mockResolvedValue() }, configurable: true })
  globalThis.fetch = vi.fn(async (url, opts) => {
    const method = opts?.method || 'GET'
    sent.push(method)
    asked.push(url.split('?')[1] ?? '')
    if (fails.includes(method)) return { ok: false, status: 500, json: async () => ({ detail: 'boom' }) }
    if (method === 'POST') state = { enabled: true, token: 'tok-2', options: state.enabled ? state.options : url.endsWith('options=true') }
    if (method === 'PATCH') state = { ...state, options: url.endsWith('options=true') }
    if (method === 'DELETE') state = { enabled: false, token: null, options: true }
    return { ok: true, json: async () => state }
  })
})
const open = async () => {
  render(<SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><TrackRecordShareCard /></SWRConfig>)
  await waitFor(() => expect(screen.queryByText('Loading')).toBeNull())
}
const link = () => screen.queryByRole('textbox', { name: 'Public track record URL' })?.value ?? null
const also = () => screen.queryByRole('checkbox', { name: 'Count my option trades' })
const choose = (name) => {
  fireEvent.click(screen.getByRole('button', { name: 'Options for the public link' }))
  fireEvent.click(screen.getByRole('menuitem', { name }))
}

describe('TrackRecordShareCard', () => {
  it('says what the page shows before it is made, and makes it when asked', async () => {
    state = { enabled: false, token: null, options: true }
    await open()
    expect(screen.getByText(/the figures of your closed trades, their P&L in dollars, the equity line and the latest of them\. Your email and your accounts are never on it\.$/)).toBeInTheDocument()
    expect(link()).toBeNull()
    fireEvent.click(await screen.findByRole('button', { name: 'Create my public link' }))
    await waitFor(() => expect(link()).toBe(buildTrackRecordUrl('tok-2')))
    expect(asked.at(-1)).toBe('options=true')
    expect(also()).toBeChecked()
  })

  // 2027-01-01: a page made before that day was shared as one of share trades. Nobody's option trades are published without their doing.
  it('a page of share trades says so, and its member adds the option trades, or takes them off again', async () => {
    state = { enabled: true, token: 'tok-1', options: false }
    await open()
    await waitFor(() => expect(also()).not.toBeChecked())
    expect(screen.getByText(/It counts your share trades only\.$/)).toBeInTheDocument()
    fireEvent.click(also())
    expect(await screen.findByText('Your option trades count on the page now.')).toBeInTheDocument()
    expect([sent.at(-1), asked.at(-1)]).toEqual(['PATCH', 'options=true'])
    expect(also()).toBeChecked()
    expect(screen.queryByText(/share trades only/)).toBeNull()
    fireEvent.click(also())
    expect(await screen.findByText('Your option trades are off the page.')).toBeInTheDocument()
    expect(asked.at(-1)).toBe('options=false')
    expect(link()).toBe(buildTrackRecordUrl('tok-1'))
  })

  it('a change that fails says so and leaves the box as the page is', async () => {
    state = { enabled: true, token: 'tok-1', options: false }
    fails = ['PATCH']
    await open()
    await waitFor(() => expect(also()).not.toBeChecked())
    fireEvent.click(also())
    expect(await screen.findByText('The page could not be changed. It counts what it did before.')).toBeInTheDocument()
    expect(also()).not.toBeChecked()
  })

  it('a server that does not know the choice yet: a page of share trades, and no box that would do nothing', async () => {
    state = { enabled: true, token: 'tok-1' }
    await open()
    await waitFor(() => expect(link()).toBe(buildTrackRecordUrl('tok-1')))
    expect(screen.getByText(/It counts your share trades only\.$/)).toBeInTheDocument()
    expect(also()).toBeNull()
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
