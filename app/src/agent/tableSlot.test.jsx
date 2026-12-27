// "Open as a table": only for a screen's own whole link, only while a page that can open one is on screen, and handed over once.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import AgentResult from './AgentResult'
import { handTable, onTable, setTableOpener, tableLink, takeTable } from './tableSlot'

const view = (link) => ({ kind: 'table', text: '2 matches', table: { columns: [{ key: 'ticker', label: 'Symbol' }], rows: [{ ticker: 'NVDA' }] }, link })
const LINK = { href: '/screener?s=eyJmIjp7fX0', label: 'Open in Screener' }
let off
afterEach(() => { cleanup(); off?.(); off = null; takeTable() })

describe('tableLink', () => {
  it('reads a run screen and a saved one, and nothing else', () => {
    expect(tableLink(LINK)).toEqual({ spec: 'eyJmIjp7fX0' })
    expect(tableLink({ href: '/screener?savedScreen=12', label: 'Open in Screener' })).toEqual({ id: 12 })
    for (const l of [null, {}, { href: '/screener', label: 'Open in Screener' }, { href: 'https://x.test/screener?s=abc', label: 'Open in Screener' }, { href: '/breadth', label: 'Open' }]) expect(tableLink(l)).toBeNull()
  })
  it('a link that leaves a condition out is not the screen shown, so it is never offered', () => {
    expect(tableLink({ ...LINK, label: 'Open in Screener (without Dollar volume)' })).toBeNull()
  })
})

describe('the button', () => {
  it('shows only while a page can open a table, and hands it that screen', () => {
    render(<AgentResult view={view(LINK)} />)
    expect(screen.queryByTestId('agent-open-table')).toBeNull()
    const open = vi.fn()
    act(() => { off = setTableOpener(open) })
    fireEvent.click(screen.getByTestId('agent-open-table'))
    expect(open).toHaveBeenCalledExactlyOnceWith({ spec: 'eyJmIjp7fX0' })
    act(() => { off() })
    expect(screen.queryByTestId('agent-open-table')).toBeNull()
  })
})

it('a screen is taken once, by the panel already on screen or by one that comes up, and not much later', () => {
  handTable('a')
  expect([takeTable(), takeTable()]).toEqual(['a', null])
  const got = []
  const stop = onTable(() => got.push(takeTable()))
  handTable('b'); stop(); handTable('c')
  expect(got).toEqual(['b'])
  vi.useFakeTimers({ now: Date.now() + 120_000 })
  expect(takeTable()).toBeNull()
  vi.useRealTimers()
})
