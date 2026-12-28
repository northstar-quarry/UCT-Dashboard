// ⭐⭐ (2026-12-27) "Look inside a bar" in the Code tab, on the REAL sandbox: it runs the code as typed when opened,
// follows the picked bar, reads the notes, and says where a stopped run stopped.
import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, cleanup, fireEvent, act, waitFor, within } from '@testing-library/react'
import ScriptInspect from './ScriptInspect'
import { lookInside } from '../inspect/jsInspection'

afterEach(() => { cleanup(); vi.useRealTimers() })

const BARS = Array.from({ length: 40 }, (_, i) => {
  const d = new Date(Date.UTC(2026, 0, 5 + i))
  return { t: d.toISOString().slice(0, 10), o: 100 + i, h: 102 + i, l: 99 + i, c: 101 + i, v: 1000 + i }
})
const chart = { bars: BARS }
const SRC = `indicator({ name: 'L', outputs: { v: { type: 'line', label: 'Close plus one' } },
  compute(bar) { bar.set('range', bar.high - bar.low); if (bar.index % 10 === 5) bar.log('at', bar.index); return { v: bar.close + 1 } } })`

const open = async (text = SRC, look = (s) => lookInside(s, chart)) => {
  const spy = vi.fn(look)
  const view = render(<ScriptInspect text={text} look={spy} tf="D" />)
  const box = screen.getByTestId('create-indicator-js-inspect')
  await act(async () => { box.open = true; fireEvent(box, new Event('toggle')) })
  return { spy, view, box }
}
const value = (name) => screen.getAllByTestId('create-indicator-js-inspect-value').find((r) => r.getAttribute('data-name') === name)

describe('Look inside a bar', () => {
  it('⛔ nothing runs until it is opened', async () => {
    const look = vi.fn()
    render(<ScriptInspect text={SRC} look={look} tf="D" />)
    await act(async () => { await new Promise((r) => setTimeout(r, 30)) })
    expect(look).not.toHaveBeenCalled()
    expect(screen.queryByTestId('create-indicator-js-inspect-values')).toBeNull()
  })

  it('opened, it runs the code as typed and reads the newest bar: outputs by their label, bar.set series by name', async () => {
    const { spy } = await open()
    await waitFor(() => expect(screen.getByTestId('create-indicator-js-inspect-values')).toBeTruthy())
    expect(spy).toHaveBeenCalledWith(SRC)
    expect(screen.getByTestId('create-indicator-js-inspect-when').textContent).toMatch(/2026.*\(latest\)/)
    expect(value('v').textContent).toContain('Close plus one')
    expect(value('v').textContent).toContain('141')
    expect(value('range').textContent).toContain('3')
    expect(value('range').getAttribute('data-kind')).toBe('series')
  })

  it('the picker moves one bar at a time, and the values follow', async () => {
    await open()
    await waitFor(() => expect(screen.getByTestId('create-indicator-js-inspect-values')).toBeTruthy())
    expect(screen.getByTestId('create-indicator-js-inspect-next').disabled).toBe(true)
    fireEvent.click(screen.getByTestId('create-indicator-js-inspect-prev'))
    expect(value('v').textContent).toContain('140')
    expect(screen.getByTestId('create-indicator-js-inspect-when').textContent).not.toContain('latest')
    fireEvent.change(screen.getByTestId('create-indicator-js-inspect-range'), { target: { value: '0' } })
    expect(value('v').textContent).toContain('102')
    expect(screen.getByTestId('create-indicator-js-inspect-prev').disabled).toBe(true)
  })

  it('a bar’s notes are read on that bar, and the list of bars with notes jumps to one', async () => {
    await open()
    await waitFor(() => expect(screen.getByTestId('create-indicator-js-inspect-logged')).toBeTruthy())
    expect(screen.getByTestId('create-indicator-js-inspect-nologs').textContent).toBe('No bar.log notes on this bar.')
    const jumps = screen.getAllByTestId('create-indicator-js-inspect-jump')
    expect(jumps.map((j) => j.getAttribute('data-index'))).toEqual(['35', '25', '15', '5'])
    fireEvent.click(jumps[1])
    expect(within(screen.getByTestId('create-indicator-js-inspect-logs')).getByText('at 25')).toBeTruthy()
    expect(value('v').textContent).toContain('127')
  })

  it('a program with no notes is told how to write one', async () => {
    await open(SRC.replace("bar.log('at', bar.index)", 'void 0'))
    await waitFor(() => expect(screen.getByTestId('create-indicator-js-inspect-nologs')).toBeTruthy())
    expect(screen.getByTestId('create-indicator-js-inspect-nologs').textContent).toContain('bar.log(')
    expect(screen.queryByTestId('create-indicator-js-inspect-logged')).toBeNull()
  })

  it('⛔ a run that stops says the bar and the line, stands on that bar, and shows the notes written there', async () => {
    const stops = `indicator({ name: 'S', outputs: { v: { type: 'line' } },
  compute(bar) {
    bar.log('before', bar.index)
    if (bar.index === 12) bar.nosuch()
    return { v: 1 } } })`
    await open(stops)
    const said = await screen.findByTestId('create-indicator-js-inspect-stopped')
    expect(said.textContent).toMatch(/^It stopped on .*2026/)
    expect(said.textContent).toContain('(line 4)')
    expect(screen.getByTestId('create-indicator-js-inspect-range').value).toBe('12')
    expect(within(screen.getByTestId('create-indicator-js-inspect-logs')).getByText('before 12')).toBeTruthy()
    expect(screen.queryByTestId('create-indicator-js-inspect-values')).toBeNull()
  })

  it('a change to the text is read again after a pause, keeping the picked bar', async () => {
    const { spy, view } = await open()
    await waitFor(() => expect(screen.getByTestId('create-indicator-js-inspect-values')).toBeTruthy())
    fireEvent.click(screen.getByTestId('create-indicator-js-inspect-prev'))
    const next = SRC.replace('bar.close + 1', 'bar.close + 2')
    view.rerender(<ScriptInspect text={next} look={spy} tf="D" />)
    expect(screen.getByTestId('create-indicator-js-inspect-when').textContent).toContain('reading your change')
    await waitFor(() => expect(value('v').textContent).toContain('141'), { timeout: 3000 })   // bar 38: 139 + 2
    expect(spy).toHaveBeenLastCalledWith(next)
    expect(screen.getByTestId('create-indicator-js-inspect-when').textContent).not.toContain('reading')
  })

  it('what the look cannot fetch is said', async () => {
    await open(`indicator({ name: 'R', data: ['EV-FRR-D0'], outputs: { v: { type: 'line' } }, compute(bar) { return { v: bar.data('EV-FRR-D0') } } })`)
    const note = await screen.findByTestId('create-indicator-js-inspect-note')
    expect(note.textContent).toContain('UCT data (EV-FRR-D0)')
    expect(value('v').getAttribute('data-empty')).toBe('true')
  })
})
