// The date box hands each draft to its host as the member types (zero-network plan PR 1.2): `onDraft(text, ms)`, the
// masked text and the date Enter will go to (chart/dateText parseDate, whole: review of #2987, N1); Escape ends it.
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import ChartDateNav from './ChartDateNav'

const meta = () => ({ rightMs: Date.UTC(2026, 10, 13), firstMs: Date.UTC(2000, 0, 3), lastMs: Date.UTC(2026, 10, 13), firstYear: 2000, lastYear: 2026, fullyLoaded: true, loading: false })
const field = () => screen.getByPlaceholderText('M/D/YYYY')

describe('ChartDateNav onDraft', () => {
  it('each keystroke hands the masked draft and its date over; the date is whole only with its last digit', () => {
    const onDraft = vi.fn()
    render(<ChartDateNav paneRef={{ current: { getDateMeta: meta } }} nav={{ goToDate: vi.fn() }} onDraft={onDraft} />)
    fireEvent.focus(field())
    let typed = ''
    for (const d of '03142006') { typed += d; fireEvent.change(field(), { target: { value: typed } }) }
    expect(onDraft.mock.calls.at(-1)[0]).toBe('03/14/2006')
    // (2026-12-19) 03/14/20 and 03/14/200 are no date yet (the year is typed on: the sweeps warmed 2020 while 2006 was
    // typed); 03/14/2006 is the date
    expect(onDraft.mock.calls.map((c) => c[1]).filter((x) => x != null)).toEqual([Date.UTC(2006, 2, 14)])
  })
  it('Enter goes to the date the last draft named (one parser), and Escape ends the draft', () => {
    const onDraft = vi.fn()
    const nav = { goToDate: vi.fn() }
    render(<ChartDateNav paneRef={{ current: { getDateMeta: meta } }} nav={nav} onDraft={onDraft} />)
    fireEvent.focus(field())
    fireEvent.change(field(), { target: { value: '03142006' } })
    const ms = onDraft.mock.calls.at(-1)[1]
    expect(ms).toBe(Date.UTC(2006, 2, 14))
    fireEvent.keyDown(field(), { key: 'Enter' })
    expect(nav.goToDate).toHaveBeenCalledWith(ms)
    // a 2-digit year warms nothing as a draft, and Enter still goes to 20YY
    fireEvent.focus(field())
    fireEvent.change(field(), { target: { value: '031406' } })
    expect(onDraft.mock.calls.at(-1)[1]).toBe(null)
    fireEvent.keyDown(field(), { key: 'Enter' })
    expect(nav.goToDate).toHaveBeenLastCalledWith(Date.UTC(2006, 2, 14))
    fireEvent.focus(field())
    fireEvent.keyDown(field(), { key: 'Escape' })
    expect(onDraft).toHaveBeenLastCalledWith('', null)
  })
  // (review of #3722, F3) a draft left behind keeps a hidden layer at its date: every way out of the edit ends it, except Go
  it('F3 leaving the field ends the draft', () => {
    const onDraft = vi.fn()
    render(<ChartDateNav paneRef={{ current: { getDateMeta: meta } }} nav={{ goToDate: vi.fn() }} onDraft={onDraft} />)
    fireEvent.focus(field())
    fireEvent.change(field(), { target: { value: '03142006' } })
    expect(onDraft.mock.calls.at(-1)[1], 'NON-VACUITY: a date was drafted').toBe(Date.UTC(2006, 2, 14))
    fireEvent.blur(field())
    expect(onDraft).toHaveBeenLastCalledWith('', null)
  })
  it('F3 Enter on a date that does not parse ends the draft, and goes nowhere', () => {
    const onDraft = vi.fn()
    const nav = { goToDate: vi.fn() }
    render(<ChartDateNav paneRef={{ current: { getDateMeta: meta } }} nav={nav} onDraft={onDraft} />)
    fireEvent.focus(field())
    fireEvent.change(field(), { target: { value: '0314' } })
    onDraft.mockClear()
    fireEvent.keyDown(field(), { key: 'Enter' })
    expect(nav.goToDate).not.toHaveBeenCalled()
    expect(onDraft).toHaveBeenCalledWith('', null)
  })
  it('F3 the blur after Go leaves the draft to the host (ending it would abort the warm Go reads)', () => {
    const onDraft = vi.fn()
    const nav = { goToDate: vi.fn() }
    render(<ChartDateNav paneRef={{ current: { getDateMeta: meta } }} nav={nav} onDraft={onDraft} />)
    fireEvent.focus(field())
    fireEvent.change(field(), { target: { value: '03142006' } })
    onDraft.mockClear()
    fireEvent.keyDown(field(), { key: 'Enter' })
    fireEvent.blur(field())
    expect(nav.goToDate).toHaveBeenCalled()
    expect(onDraft).not.toHaveBeenCalled()
    // the next edit left without Go ends its draft again
    fireEvent.focus(field())
    fireEvent.blur(field())
    expect(onDraft).toHaveBeenLastCalledWith('', null)
  })
})
