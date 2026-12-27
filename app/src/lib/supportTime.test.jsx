import { describe, it, expect, vi, afterEach } from 'vitest'
import { act, cleanup, render, screen } from '@testing-library/react'
import { exactTime, friendlyTime, stampDate } from './supportTime'
import SupportTime from '../components/ui/SupportTime'

afterEach(() => { cleanup(); vi.useRealTimers() })

const NOW = new Date(2026, 11, 26, 18, 0, 0).getTime()
const ago = (ms) => new Date(NOW - ms).toISOString()

describe('friendlyTime', () => {
  it('is a short word while fresh', () => {
    expect(friendlyTime(ago(20 * 1000), NOW)).toBe('just now')
    expect(friendlyTime(ago(5 * 60 * 1000), NOW)).toBe('5m ago')
    expect(friendlyTime(ago(3 * 3600 * 1000), NOW)).toBe('3h ago')
    expect(friendlyTime(ago(2 * 86400 * 1000), NOW)).toBe('2d ago')
    expect(friendlyTime(ago(6 * 86400 * 1000 + 3600 * 1000), NOW)).toBe('6d ago')
  })
  it('is a real date once it is a week old, with the year only when it is another year', () => {
    expect(friendlyTime(new Date(2026, 11, 19, 9, 0).toISOString(), NOW)).toBe('Dec 19')
    expect(friendlyTime(new Date(2026, 9, 3, 9, 0).toISOString(), NOW)).toBe('Oct 3')
    expect(friendlyTime(new Date(2025, 11, 19, 9, 0).toISOString(), NOW)).toBe('Dec 19, 2025')
  })
  it('never says a month count, and a stamp from the future is just now', () => {
    expect(friendlyTime(new Date(2026, 8, 1).toISOString(), NOW)).not.toMatch(/mo ago/)
    expect(friendlyTime(new Date(NOW + 5000).toISOString(), NOW)).toBe('just now')
  })
  it('answers nothing for nothing or nonsense', () => {
    expect(friendlyTime(null, NOW)).toBe('')
    expect(friendlyTime('not a date', NOW)).toBe('')
    expect(exactTime(undefined)).toBe('')
    expect(stampDate('')).toBe(null)
  })
  it('reads a zone-less server stamp as UTC', () => {
    const utc = Date.UTC(2026, 11, 26, 12, 0, 0)
    expect(friendlyTime('2026-12-26 11:55:00', utc)).toBe('5m ago')
  })
})

describe('exactTime', () => {
  it('is the full date and time', () => {
    expect(exactTime(new Date(2026, 11, 26, 18, 7).toISOString())).toMatch(/^Dec 26, 2026, 6:07\sPM$/)
  })
})

describe('SupportTime', () => {
  it('is a time element with the exact time as its title', () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    render(<SupportTime value={ago(5 * 60 * 1000)} prefix="Updated " />)
    const el = screen.getByText('Updated 5m ago')
    expect(el.tagName).toBe('TIME')
    expect(el.getAttribute('datetime')).toBe(ago(5 * 60 * 1000))
    expect(el.getAttribute('title')).toMatch(/^Dec 26, 2026, 5:55\sPM$/)
  })
  it('moves on by itself as the minutes pass', () => {
    vi.useFakeTimers()
    vi.setSystemTime(NOW)
    render(<SupportTime value={ago(5 * 60 * 1000)} />)
    expect(screen.getByText('5m ago')).toBeTruthy()
    act(() => { vi.advanceTimersByTime(2 * 60 * 1000 + 1000) })
    expect(screen.getByText('7m ago')).toBeTruthy()
  })
  it('draws nothing for a missing stamp', () => {
    const { container } = render(<SupportTime value={null} />)
    expect(container.innerHTML).toBe('')
  })
})
