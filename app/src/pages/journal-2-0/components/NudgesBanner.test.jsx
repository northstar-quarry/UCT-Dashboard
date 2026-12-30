import { beforeEach, describe, expect, it, vi } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, useLocation } from 'react-router-dom'
import { SWRConfig } from 'swr'
import NudgesBanner from './NudgesBanner'

const T = { loss: 3, win: 5, staleDays: 30 }
const state = (over) => ({ lossStreakCount: 0, winStreakCount: 0, staleCount: 0, thresholds: T, ...over })
let total
function Where() { return <output>{useLocation().pathname + useLocation().search}</output> }
const show = (props) => render(
  <SWRConfig value={{ provider: () => new Map(), dedupingInterval: 0 }}><MemoryRouter><NudgesBanner accountId="acct1" {...props} /><Where /></MemoryRouter></SWRConfig>)
const box = () => screen.queryByRole('region', { name: 'Things to look at' })

beforeEach(() => {
  localStorage.clear()
  total = 0
  globalThis.fetch = vi.fn(async () => ({ ok: true, json: async () => ({ total }) }))
})

describe('NudgesBanner', () => {
  it.each([['the state is not read yet', undefined], ['there is nothing to say', state()]])('draws nothing when %s', (_, s) => {
    show({ state: s })
    expect(box()).toBeNull()
  })

  it('one thing is the line itself, with its own button', () => {
    show({ state: state({ lossStreakCount: 3 }) })
    expect(screen.getByText('3 losses in a row today. Take a break before the next trade.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { expanded: false })).toBeNull()
  })

  it('several are one line that opens: the most urgent is read without opening it', async () => {
    total = 5
    show({ state: state({ lossStreakCount: 4, winStreakCount: 6, staleCount: 2 }) })
    const line = await screen.findByRole('button', { name: /^4 things to look at/ })
    expect(line.textContent).toBe('4 things to look at4 losses in a row today. Take a break before the next trade.')
    expect(screen.queryByRole('listitem')).toBeNull()
    fireEvent.click(line)
    expect(screen.getAllByRole('listitem').map((li) => li.querySelector('span').textContent)).toEqual([
      '4 losses in a row today. Take a break before the next trade.',
      '6 wins in a row. Keep your size where it is.',
      '2 positions held over 30 days without a note.',
      '5 trades from your broker have no setup yet.',
    ])
  })

  it('one that is put off is gone for an hour, here and where the same memory is read', () => {
    const { rerender } = show({ state: state({ lossStreakCount: 4 }) })
    fireEvent.click(screen.getByRole('button', { name: 'Snooze loss-streak nudge' }))
    expect(box()).toBeNull()
    const until = JSON.parse(localStorage.getItem('uct.j2.nudges.dismissed.acct1')).loss
    expect(until - Date.now()).toBeGreaterThan(59 * 60 * 1000)
    rerender(<div />)
    show({ state: state({ lossStreakCount: 4 }) })
    expect(box()).toBeNull()
  })

  it('the broker\'s trades without a setup lead to the closed trades', async () => {
    total = 1
    show({ state: state() })
    expect(await screen.findByText('1 trade from your broker has no setup yet.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Add setups' }))
    await waitFor(() => expect(screen.getByRole('status').textContent).toBe('/journal/trades?seg=closed'))
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(box()).toBeNull()
  })
})
