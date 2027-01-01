// ⭐ (2026-12-28) what the chart could not hand the program it draws, said on the Chat's card (`ScriptReadNotes.jsx`) by
// the asker the Code tab shares (`useScriptReadNotes.js`). Real timers: the asker waits `READ_NOTES_MS` between tries.
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, cleanup, waitFor, act } from '@testing-library/react'
import ScriptReadNotes from './ScriptReadNotes'
import { READ_NOTES_LATE_MS, READ_NOTES_MS, READ_NOTES_TRIES, CARD_NOT_DRAWN, notDrawnNote, isNotDrawnNote, cardLineNotDrawn } from './scriptCodeWords'

afterEach(() => { cleanup() })
const WHY = '`SCR:SHORT_FLOAT_PCT` on SPY holds no values yet. It reads empty here.'
const box = () => screen.queryByTestId('create-indicator-standin-read-notes')
const wait = (ms) => act(async () => { await new Promise((r) => setTimeout(r, ms)) })

describe('the Chat card says what the chart could not give the program', () => {
  it('the reason is shown, as a status a screen reader hears, for the program it was asked about', async () => {
    const readNotes = vi.fn(async () => ({ pending: false, notes: [WHY] }))
    render(<ScriptReadNotes source="A" readNotes={readNotes} />)
    expect(box()).toBeNull()                                         // nothing is claimed before the answer
    await waitFor(() => expect(box()).toBeTruthy(), { timeout: 4000 })
    expect(box().textContent).toBe(WHY)
    expect(box().getAttribute('role')).toBe('status')
    expect(readNotes).toHaveBeenCalledWith('A')
  })

  it('a read still on its way is asked again, and said once it is known', async () => {
    let n = 0
    const readNotes = vi.fn(async () => { n += 1; return n < 3 ? { pending: true, notes: [] } : { pending: false, notes: [WHY] } })
    render(<ScriptReadNotes source="A" readNotes={readNotes} />)
    await waitFor(() => expect(box()).toBeTruthy(), { timeout: READ_NOTES_MS * 6 })
    expect(readNotes).toHaveBeenCalledTimes(3)
  })

  it('⛔ a note about the last program is never shown under the next one', async () => {
    const readNotes = vi.fn(async (src) => (src === 'A' ? { pending: false, notes: [WHY] } : { pending: false, notes: [] }))
    const view = render(<ScriptReadNotes source="A" readNotes={readNotes} />)
    await waitFor(() => expect(box()).toBeTruthy(), { timeout: 4000 })
    view.rerender(<ScriptReadNotes source="B" readNotes={readNotes} />)
    expect(box()).toBeNull()                                         // at once, before B is even asked
    await wait(READ_NOTES_MS + 300)
    expect(readNotes).toHaveBeenLastCalledWith('B')
    expect(box()).toBeNull()
  })

  it('⛔ CONTROLS: nothing to say draws nothing; an asker that throws, or none at all, draws nothing', async () => {
    const quiet = vi.fn(async () => ({ pending: false, notes: [] }))
    const view = render(<ScriptReadNotes source="A" readNotes={quiet} />)
    await wait(READ_NOTES_MS + 300)
    expect(quiet).toHaveBeenCalledTimes(1)
    expect(box()).toBeNull()
    view.rerender(<ScriptReadNotes source="C" readNotes={vi.fn(async () => { throw new Error('x') })} />)
    await wait(READ_NOTES_MS + 300)
    expect(box()).toBeNull()
    view.rerender(<ScriptReadNotes source="D" readNotes={null} />)
    await wait(READ_NOTES_MS + 300)
    expect(box()).toBeNull()
  })

  it('a read that never arrives stops being asked', async () => {
    expect(READ_NOTES_TRIES).toBeGreaterThan(1)
    const readNotes = vi.fn(async () => ({ pending: true, notes: [] }))
    vi.useFakeTimers()
    try {
      render(<ScriptReadNotes source="A" readNotes={readNotes} />)
      for (let i = 0; i < READ_NOTES_TRIES + 5; i += 1) await act(async () => { await vi.advanceTimersByTimeAsync(READ_NOTES_MS + 10) })
      expect(readNotes).toHaveBeenCalledTimes(READ_NOTES_TRIES)
      expect(box()).toBeNull()
    } finally { vi.useRealTimers() }
  })

  it('⭐ (2026-12-31) a read that is late is named, and the note goes when it arrives', async () => {
    const LATE = '`SOXX` has not arrived yet and is being asked for again. It reads empty here.'
    let here = false
    const readNotes = vi.fn(async () => (here ? { pending: false, notes: [] } : { pending: true, notes: [LATE] }))
    vi.useFakeTimers()
    try {
      render(<ScriptReadNotes source="A" readNotes={readNotes} />)
      const pass = (ms) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
      await pass(READ_NOTES_MS * 2)
      expect(box(), 'a first failure is not news: it is usually there a moment later').toBeNull()
      for (let i = 0; i < READ_NOTES_TRIES; i += 1) await pass(READ_NOTES_MS + 10)
      expect(box().textContent).toContain('has not arrived yet')
      here = true
      await pass(READ_NOTES_LATE_MS + 10)
      expect(box()).toBeNull()
    } finally { vi.useRealTimers() }
  })
})

// ⭐ (2026-12-29) the card's own "It is drawn on your chart now. ..." is said by this component when handed (`line`),
// because whether it is true is its asker's answer.
describe('the card\'s "drawn" line follows what the chart said', () => {
  const LINE = 'It is drawn on your chart now. Nothing is added until you say so.'
  const STOP = notDrawnNote('not drawn: it reads the 60-minute timeframe, and this chart\'s bars are a day or longer')
  const line = () => screen.queryByTestId('create-indicator-standin-drawn')

  it('⭐ a program the chart did not draw: the line says so, keeps what follows, and the reason is the note under it', async () => {
    render(<ScriptReadNotes source="A" readNotes={vi.fn(async () => ({ pending: false, notes: [STOP], notDrawn: true }))} line={LINE} />)
    await waitFor(() => expect(box()).toBeTruthy(), { timeout: 4000 })
    expect(line().textContent).toBe(`${CARD_NOT_DRAWN} Nothing is added until you say so.`)
    expect(line().textContent).not.toContain('It is drawn')
    expect(line().getAttribute('data-drawn')).toBe('false')
    expect(box().textContent).toBe(STOP)
    expect(line().compareDocumentPosition(box()) & 4).toBe(4)       // the reason is BELOW the line that points at it
  })

  it('⛔ CONTROLS: a program the chart drew keeps its line word for word, with or without another note', async () => {
    const view = render(<ScriptReadNotes source="A" readNotes={vi.fn(async () => ({ pending: false, notes: [] }))} line={LINE} />)
    expect(line().textContent).toBe(LINE)                            // said at once, as it always was
    await wait(READ_NOTES_MS + 300)
    expect(line().textContent).toBe(LINE)
    expect(line().getAttribute('data-drawn')).toBe('true')
    view.rerender(<ScriptReadNotes source="B" readNotes={vi.fn(async () => ({ pending: false, notes: [WHY] }))} line={LINE} />)
    await waitFor(() => expect(box()).toBeTruthy(), { timeout: 4000 })
    expect(line().textContent).toBe(LINE)                            // an empty read is not "not drawn"
  })

  it('with no line it draws only the notes, as before', async () => {
    render(<ScriptReadNotes source="A" readNotes={vi.fn(async () => ({ pending: false, notes: [STOP] }))} />)
    await waitFor(() => expect(box()).toBeTruthy(), { timeout: 4000 })
    expect(line()).toBeNull()
  })
})

describe('the words', () => {
  it('a stop becomes one sentence, and is known again', () => {
    expect(notDrawnNote('not drawn: its code stopped with an error (x). Ask for a fix')).toBe('It is not drawn: its code stopped with an error (x). Ask for a fix.')
    expect(notDrawnNote('Not drawn:   it ran too long.  ')).toBe('It is not drawn: it ran too long.')
    expect(isNotDrawnNote(notDrawnNote('not drawn: x'))).toBe(true)
    for (const other of [WHY, 'It is drawn on your chart now.', '', null, undefined, 7]) expect(isNotDrawnNote(other)).toBe(false)
  })
  it('the card line keeps everything after its first sentence', () => {
    expect(cardLineNotDrawn('It is drawn on your chart now. Nothing is saved until you save it.')).toBe(`${CARD_NOT_DRAWN} Nothing is saved until you save it.`)
    expect(cardLineNotDrawn('It is drawn on your chart now in place of your indicator. Nothing is added until you say so, and Undo brings the original back.'))
      .toBe(`${CARD_NOT_DRAWN} Nothing is added until you say so, and Undo brings the original back.`)
    expect(cardLineNotDrawn('One sentence only')).toBe(CARD_NOT_DRAWN)
    expect(cardLineNotDrawn(null)).toBe(CARD_NOT_DRAWN)
  })
})
