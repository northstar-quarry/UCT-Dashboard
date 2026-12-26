// The bar that is on screen while the tab records (recording/RecordingBar.jsx): what it says, that Stop is always
// reachable, and that it never has to be found with a pointer.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import RecordingBar, { BAR_Z } from './RecordingBar'
import { MAX_SECONDS, createRecordingKeeper } from './recordingKeeper'

const CSS = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'RecordingBar.module.css'), 'utf8')
  .replace(/\/\*[\s\S]*?\*\//g, '')

const bar = () => document.querySelector('[data-recording-bar]')
const button = () => bar().querySelector('[data-recording-stop]')
const said = () => screen.getByRole('status').textContent
function mount(patch) {
  const keeper = createRecordingKeeper()
  keeper.session = { stop: vi.fn(), cancel: vi.fn() }
  keeper.set(patch)
  render(<RecordingBar keeper={keeper} />)
  return keeper
}

afterEach(() => cleanup())

describe('the countdown', () => {
  it('counts down, and its button is Cancel: nothing is being recorded yet', () => {
    const keeper = mount({ phase: 'countdown', left: 3 })
    expect(bar().getAttribute('data-phase')).toBe('countdown')
    expect(bar().textContent).toContain('Recording starts in 3')
    expect(button().textContent).toBe('Cancel')
    act(() => keeper.set({ left: 2 }))
    expect(said()).toBe('Recording starts in 2')
    fireEvent.click(button())
    expect(keeper.session.stop).toHaveBeenCalledTimes(1)
  })
})

describe('recording', () => {
  it('says so, with the time against the thirty seconds, and Stop', () => {
    const keeper = mount({ phase: 'recording', seconds: 7 })
    expect(bar().getAttribute('data-phase')).toBe('recording')
    expect(bar().textContent).toContain('Recording')
    expect(bar().textContent).toContain('0:07')
    expect(bar().textContent).toContain('/ 0:30')
    expect(button().textContent).toBe('Stop')
    fireEvent.click(button())
    expect(keeper.session.stop).toHaveBeenCalledTimes(1)
  })

  it('a screen reader hears that it records once, not once a second', () => {
    const keeper = mount({ phase: 'recording', seconds: 1 })
    const before = said()
    act(() => keeper.set({ seconds: 2 }))
    act(() => keeper.set({ seconds: 3 }))
    expect(said()).toBe(before)
    expect(before).toBe('Recording')
  })

  it('Escape on the bar stops it, and the key goes no further', () => {
    const keeper = mount({ phase: 'recording', seconds: 3 })
    const outer = vi.fn()
    document.body.addEventListener('keydown', outer)
    const notPrevented = fireEvent.keyDown(bar(), { key: 'Escape' })
    document.body.removeEventListener('keydown', outer)
    expect(keeper.session.stop).toHaveBeenCalledTimes(1)
    expect(notPrevented).toBe(false)
    fireEvent.keyDown(bar(), { key: 'Enter' })
    expect(keeper.session.stop).toHaveBeenCalledTimes(1)
  })
})

describe('saving', () => {
  it('says the recording is being saved; Stop stays where it is and does nothing more', () => {
    const keeper = mount({ phase: 'saving' })
    expect(bar().getAttribute('data-phase')).toBe('saving')
    expect(said()).toBe('Saving your recording…')
    expect(button().getAttribute('aria-disabled')).toBe('true')
    expect(button().disabled).toBe(false)                           // never `disabled`: it may hold focus
    fireEvent.click(button())
    fireEvent.keyDown(bar(), { key: 'Escape' })
    expect(keeper.session.stop).not.toHaveBeenCalled()
  })
})

describe('⛔ always reachable', () => {
  it('a layer of its own on the body, above every sheet, kept live when one makes the page behind it inert', () => {
    mount({ phase: 'recording', seconds: 1 })
    expect(bar().parentElement).toBe(document.body)
    expect(bar().getAttribute('data-sheet-keep-live')).toBe(String(BAR_Z))
    expect(Number(bar().style.zIndex)).toBe(BAR_Z)
    expect(BAR_Z).toBeGreaterThan(8600)                             // the ticker popup's own layer
  })

  it('it is left out of a picture of the page, like the panel it stands in for', () => {
    mount({ phase: 'recording', seconds: 1 })
    expect(bar().hasAttribute('data-report-skip')).toBe(true)
  })

  it('⛔ over an open dialog it is Stop that takes focus: that dialog keeps Tab to itself, so from the bar a keyboard could not reach Stop', () => {
    const dialog = document.createElement('div')
    dialog.setAttribute('data-sheet-panel', '')
    document.body.appendChild(dialog)
    try {
      mount({ phase: 'recording', seconds: 1 })
      expect(document.activeElement).toBe(button())
    } finally { dialog.remove() }
  })

  it('it takes focus itself as it appears (not its button: a Space meant for the page must not stop the recording)', () => {
    mount({ phase: 'countdown', left: 3 })
    expect(document.activeElement).toBe(bar())
    expect(bar().getAttribute('role')).toBe('group')
    expect(bar().getAttribute('aria-label')).toBe('Recording this tab')
  })
})

describe('the stylesheet', () => {
  it('⛔ the dot beats for as long as a recording can last and then rests: nothing animates without an end', () => {
    expect(CSS).not.toMatch(/\binfinite\b/)
    const beat = CSS.match(/\.bar\[data-phase="recording"\] \.dot \{ animation: beat ([\d.]+)s ease-in-out (\d+); \}/)
    expect(beat).not.toBeNull()
    expect(Number(beat[1]) * Number(beat[2])).toBeGreaterThanOrEqual(MAX_SECONDS)
    expect(Number(beat[1]) * (Number(beat[2]) - 1)).toBeLessThan(MAX_SECONDS)      // and not one beat more than it needs
  })

  it('reduced motion: the bar does not slide in and the dot does not beat', () => {
    const block = CSS.slice(CSS.indexOf('@media (prefers-reduced-motion: reduce)'))
    expect(block).toContain('.bar { animation: none; }')
    expect(block).toContain('.bar[data-phase="recording"] .dot { animation: none; }')
  })
})
