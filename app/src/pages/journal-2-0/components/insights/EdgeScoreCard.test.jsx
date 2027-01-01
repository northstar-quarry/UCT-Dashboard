import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'

// The section reads the filters through useScope for the link it copies; the real codec (scope.js) writes them, so the
// address is the one another member would open. The drawing of the image and the two ways out of the browser are mocked.
vi.mock('echarts-for-react', () => ({ default: () => <div data-testid="echart" /> }))
let scope
vi.mock('../../hooks/useScope', () => ({ default: () => ({ scope }) }))
const flag = vi.hoisted(() => ({ png: true }))
vi.mock('../../featureFlags', () => ({ useFeatureFlag: () => flag.png }))
const mocks = vi.hoisted(() => ({ renderEdgeCardPng: vi.fn(), downloadBlob: vi.fn(), copyBlobToClipboard: vi.fn() }))
vi.mock('../../lib/edgeCardPng', () => ({ renderEdgeCardPng: mocks.renderEdgeCardPng }))
vi.mock('../../../../components/chart/chartScreenshot', () => ({ downloadBlob: mocks.downloadBlob, copyBlobToClipboard: mocks.copyBlobToClipboard }))

import EdgeScoreCard from './EdgeScoreCard'

const BLOB = new Blob(['png'], { type: 'image/png' })
const EDGE = { score: 1.234, components: { winRate: 0.55, winCount: 22, lossCount: 18, profitFactor: 1.8, rConsistency: 0.62, tradeCount: 42 }, trend: [] }
const FEW = { score: null, components: { winRate: 0.5, winCount: 3, lossCount: 3, profitFactor: null, rConsistency: null, tradeCount: 6 } }
const NO_R = { score: null, components: { winRate: 0.5, profitFactor: 1.2, rConsistency: null, tradeCount: 40 } }

const setClipboard = (value) => Object.defineProperty(navigator, 'clipboard', { value, configurable: true, writable: true })
const figures = () => Object.fromEntries([...document.querySelectorAll('dl > div')].map((d) => [d.querySelector('dt').textContent, d.querySelector('dd').textContent]))
const menu = () => { fireEvent.click(screen.getByRole('button', { name: 'Share the edge score' })); return screen.getByRole('menu') }
const rows = () => within(menu()).getAllByRole('menuitem').map((r) => r.textContent)
const choose = (words) => fireEvent.click(within(menu()).getByRole('menuitem', { name: words }))

beforeEach(() => {
  scope = { acct: null, from: null, to: null, symbol: null, sides: [], setups: ['VCP'], tags: [] }
  flag.png = true
  mocks.renderEdgeCardPng.mockReset().mockResolvedValue(BLOB)
  mocks.downloadBlob.mockReset()
  mocks.copyBlobToClipboard.mockReset().mockResolvedValue(true)
  setClipboard({ writeText: vi.fn().mockResolvedValue() })
})
afterEach(() => { document.documentElement.removeAttribute('data-privacy') })

describe('EdgeScoreCard', () => {
  it('leads with the score and shows what it is made of', () => {
    render(<EdgeScoreCard edge={EDGE} />)
    expect(figures()).toEqual({ Score: '1.234', 'Win rate': '55%', 'Profit factor': '1.80', 'R consistency': '62%', Trades: '42' })
    expect(screen.getByText('1.234')).toHaveAttribute('data-lead')
    // No line over the title and no slogan under it.
    expect(document.body.textContent).not.toMatch(/UCT|The one number/i)
  })

  it('under ten trades: what is missing, never a made-up score', () => {
    render(<EdgeScoreCard edge={FEW} />)
    expect(screen.getByText('The score needs 10 closed trades. You have 6.')).toBeInTheDocument()
    expect(figures()).toEqual({ 'Win rate': '3 of 6', 'Profit factor': '—', 'R consistency': '—', Trades: '6' })
    expect(document.querySelector('[data-lead]')).toBeNull()
    for (const dd of [...document.querySelectorAll('dd')].slice(0, 3)) expect(dd).toHaveAttribute('data-few')
  })

  it('enough trades but none with an R: says what gives a trade one', () => {
    render(<EdgeScoreCard edge={NO_R} />)
    expect(screen.getByText('The score needs your results in R. A share trade has one when it had a stop, an option trade when you closed it in the Journal and its loss is limited.')).toBeInTheDocument()
    expect(figures()).not.toHaveProperty('Score')
  })

  // The server sends no parts while no trade was won or lost, and the section said "You have 0" to a member with twelve.
  it('all of them broke even: how many there are, and why there is no score', () => {
    const { rerender } = render(<EdgeScoreCard edge={{ score: null, components: null, trend: [] }} tradeCount={12} />)
    expect(screen.getByText('All of your 12 trades broke even. The score needs some that were won or lost.')).toBeInTheDocument()
    expect(document.querySelector('dl')).toBeNull()
    rerender(<EdgeScoreCard edge={{ score: null, components: null, trend: [] }} tradeCount={6} />)
    expect(screen.getByText('The score needs 10 closed trades. You have 6.')).toBeInTheDocument()
  })

  it('no trades at all: no row of dashes', () => {
    render(<EdgeScoreCard edge={{ score: null, components: null, trend: [] }} />)
    expect(screen.getByText('The score needs 10 closed trades. You have 0.')).toBeInTheDocument()
    expect(document.querySelector('dl')).toBeNull()
  })

  it('how it moved is there from the second point on', () => {
    const { rerender } = render(<EdgeScoreCard edge={{ ...EDGE, trend: [{ tradeIndex: 30, score: 1 }] }} />)
    expect(screen.queryByText('How it moved')).toBeNull()
    rerender(<EdgeScoreCard edge={{ ...EDGE, trend: [{ tradeIndex: 30, score: 1 }, { tradeIndex: 35, score: 1.2 }] }} />)
    expect(screen.getByText('How it moved')).toBeInTheDocument()
    expect(screen.getByText('Each point is the score of 30 trades')).toBeInTheDocument()
  })

  it('copies a link to this section with the filters that are set, and says so', async () => {
    render(<EdgeScoreCard edge={EDGE} />)
    choose('Copy a link to this view')
    expect(await screen.findByText('Link copied.')).toBeInTheDocument()
    const url = new URL(navigator.clipboard.writeText.mock.calls[0][0])
    expect(url.pathname).toBe('/journal')
    expect(url.searchParams.get('j2tab')).toBe('analytics')
    expect(url.searchParams.get('ins')).toBe('edge')
    expect(url.searchParams.get('sc_setup')).toBe('VCP')
  })

  it('on a board its dates are in the link too, as two days', async () => {
    scope = { ...scope, range: '2026-03-01..2026-03-31', symbol: 'F', exact: true }
    render(<EdgeScoreCard edge={EDGE} />)
    choose('Copy a link to this view')
    await waitFor(() => expect(navigator.clipboard.writeText).toHaveBeenCalled())
    const asked = Object.fromEntries(new URL(navigator.clipboard.writeText.mock.calls[0][0]).searchParams)
    expect(asked).toMatchObject({ ins: 'edge', sc_from: '2026-03-01', sc_to: '2026-03-31', sc_sym: 'F', sc_exact: '1', sc_setup: 'VCP' })
  })

  it('without filters the link has none', async () => {
    scope = { ...scope, setups: [] }
    render(<EdgeScoreCard edge={EDGE} />)
    choose('Copy a link to this view')
    await screen.findByText('Link copied.')
    expect(navigator.clipboard.writeText.mock.calls[0][0]).not.toContain('sc_')
  })

  it.each([['no clipboard', undefined], ['a clipboard that refuses', { writeText: () => Promise.reject(new Error('denied')) }]])('%s: shows the link itself, to be copied by hand', async (_, clipboard) => {
    setClipboard(clipboard)
    render(<EdgeScoreCard edge={EDGE} />)
    choose('Copy a link to this view')
    const field = await screen.findByLabelText('Your browser did not let us copy the link. Copy it here:')
    expect(field.value).toContain('ins=edge')
    expect(screen.queryByText('Link copied.')).toBeNull()
  })

  it('saves the score as an image', async () => {
    render(<EdgeScoreCard edge={EDGE} />)
    choose('Save as an image')
    await waitFor(() => expect(mocks.downloadBlob).toHaveBeenCalledWith(BLOB, 'edge-score.png'))
    expect(mocks.renderEdgeCardPng).toHaveBeenCalledWith(EDGE)
    expect(await screen.findByText('Image saved.')).toBeInTheDocument()
  })

  it('copies it as an image, and a copy the browser refused is not called copied', async () => {
    render(<EdgeScoreCard edge={EDGE} />)
    choose('Copy as an image')
    await waitFor(() => expect(mocks.copyBlobToClipboard).toHaveBeenCalledWith(BLOB))
    expect(await screen.findByText('Image copied.')).toBeInTheDocument()
    mocks.copyBlobToClipboard.mockResolvedValue(false)
    choose('Copy as an image')
    expect(await screen.findByText("Couldn't make the image. Try again.")).toBeInTheDocument()
  })

  it('an image that cannot be drawn is said, and nothing is saved', async () => {
    mocks.renderEdgeCardPng.mockRejectedValue(new Error('boom'))
    render(<EdgeScoreCard edge={EDGE} />)
    choose('Save as an image')
    expect(await screen.findByText("Couldn't make the image. Try again.")).toBeInTheDocument()
    expect(mocks.downloadBlob).not.toHaveBeenCalled()
  })

  it('the images are left out while their switch is off or there is no score; the link stays', () => {
    flag.png = false
    const { unmount } = render(<EdgeScoreCard edge={EDGE} />)
    expect(rows()).toEqual(['Copy a link to this view'])
    unmount()
    flag.png = true
    render(<EdgeScoreCard edge={FEW} />)
    expect(rows()).toEqual(['Copy a link to this view'])
  })

  it('privacy mode holds the images back and says why', () => {
    document.documentElement.setAttribute('data-privacy', 'on')
    render(<EdgeScoreCard edge={EDGE} />)
    const open = menu()
    expect(within(open).getByRole('menuitem', { name: 'Save as an image' })).toBeDisabled()
    expect(within(open).getByRole('menuitem', { name: 'Copy as an image' })).toBeDisabled()
    expect(within(open).getByRole('menuitem', { name: 'Copy a link to this view' })).toBeEnabled()
    expect(screen.getByTestId('edge-menu').textContent).toMatch(/privacy/i)
  })

  it('renders no emoji (all iconography via UIcon)', () => {
    const { container } = render(<EdgeScoreCard edge={EDGE} />)
    expect(container.textContent).not.toMatch(/\p{Extended_Pictographic}/u)
  })
})
