// The report panel opened with words already in it (a prefill, or a draft): the caret is after them, and when they are
// taller than the text box the line the caret is on is the one shown. Seen on a real phone (Release 4): Create
// Indicator's prefill is five lines there, the box shows four, and "What went wrong: " (the line to finish) was cut off.
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { __resetSheetHistory } from '../mobile/useSheetHistory'
import { setPlaceDetail } from '../../lib/places'
import { resetTrail } from '../../lib/reportTrail'
import ReportPanel from './ReportPanel'
import { resetDrafts } from './reportDraft'
import { flip, narrow, restoreWindow, wide } from './testing/reportWindow'

const PREFILL = 'Create Indicator did not give me what I asked for.\nWhat I asked: weekly rsi on a daily chart\nWhat went wrong: '
const box = () => screen.getByRole('textbox')
const open = (props = {}) => render(<ReportPanel kind="problem" prefill={PREFILL} onClose={() => {}} {...props} />)
let tall

beforeEach(() => {
  __resetSheetHistory()
  resetDrafts()
  resetTrail()
  setPlaceDetail(null)
  wide()
  window.history.pushState({}, '', '/charts')
  globalThis.fetch = vi.fn(async () => new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } }))
  // jsdom lays nothing out: the words' height is given here (a box 120 px tall holding 172 px of words)
  tall = vi.spyOn(HTMLTextAreaElement.prototype, 'scrollHeight', 'get').mockReturnValue(172)
})
afterEach(() => {
  cleanup()
  setPlaceDetail(null)
  restoreWindow()
  window.history.pushState({}, '', '/')
  vi.restoreAllMocks()
})

describe('words already in the text box when the panel opens', () => {
  it('CONTROL: the prefill is in the box, the box has focus, and the caret is after the last word', () => {
    open()
    expect(box().value).toBe(PREFILL)
    expect(document.activeElement).toBe(box())
    expect(box().selectionStart).toBe(PREFILL.length)
    expect(box().selectionEnd).toBe(PREFILL.length)
  })

  it('the card: the box is scrolled to its last line, where the caret is', () => {
    open()
    expect(tall).toHaveBeenCalled()
    expect(box().scrollTop).toBe(172)
  })

  it('the bottom sheet (a phone): the same', () => {
    narrow()
    open()
    expect(box().closest('[data-sheet-panel]')).toBeTruthy()
    expect(box().scrollTop).toBe(172)
  })

  it('again when the layout changes under it: the new box shows the caret line too', () => {
    open()
    const first = box()
    flip({ touch: true })
    expect(box()).not.toBe(first)
    expect(box().value).toBe(PREFILL)
    expect(box().scrollTop).toBe(172)
  })

  it('a box that cannot be scrolled (no height read) is left alone and still takes focus', () => {
    tall.mockReturnValue(0)
    open()
    expect(box().scrollTop).toBe(0)
    expect(document.activeElement).toBe(box())
  })
})
