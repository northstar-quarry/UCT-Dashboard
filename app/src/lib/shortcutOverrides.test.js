// Custom chart shortcuts (Settings > Charts, owner's pick B, 2026-12-06). A member gives a chart command an extra
// Alt chord; the remapper replays the command's own default key on the same element, so the chart's matchers are
// untouched and the default key keeps working.
import { describe, it, expect } from 'vitest'
import {
  parseChord, chordOfEvent, remappable, validateOverride, buildRemap, readOverrides, eventInitFor,
} from './shortcutOverrides'

describe('shortcut overrides', () => {
  it('parses chords into an exact key event', () => {
    expect(parseChord('Alt+Shift+D')).toEqual({ alt: true, shift: true, ctrl: false, code: 'KeyD', key: 'D' })
    expect(parseChord('Shift+1')).toMatchObject({ shift: true, code: 'Digit1', key: '!' })
    expect(parseChord('1')).toMatchObject({ shift: false, code: 'Digit1', key: '1' })
    expect(parseChord('Esc')).toMatchObject({ code: 'Escape', key: 'Escape' })
    expect(parseChord('Ctrl+M')).toMatchObject({ ctrl: true, code: 'KeyM', key: 'm' })
    expect(parseChord('+ / -')).toBe(null)
    expect(parseChord('Alt+,')).toBe(null)
  })
  it('names a pressed chord the way the table writes it', () => {
    expect(chordOfEvent({ altKey: true, shiftKey: false, ctrlKey: false, metaKey: false, code: 'KeyK' })).toBe('Alt+K')
    expect(chordOfEvent({ altKey: true, shiftKey: true, ctrlKey: false, metaKey: false, code: 'Digit7' })).toBe('Alt+Shift+7')
    expect(chordOfEvent({ altKey: false, shiftKey: false, ctrlKey: false, metaKey: false, code: 'AltLeft' })).toBe(null)
  })
  it('only commands with a single plain chord are remappable', () => {
    const cmds = remappable().map((s) => s.command)
    expect(cmds).toContain('tool:fib')
    expect(cmds).toContain('tf:D')
    expect(cmds).not.toContain('zoom')
  })
  it('a custom chord must use Alt, a letter or digit, and be free', () => {
    expect(validateOverride('tool:fib', 'Alt+K', {})).toBe(null)
    expect(validateOverride('tool:fib', 'Alt+Shift+9', {})).toBe(null)
    expect(validateOverride('tool:fib', 'K', {})).toMatch(/Alt/)
    expect(validateOverride('tool:fib', 'Ctrl+K', {})).toMatch(/Alt/)
    expect(validateOverride('tool:fib', 'Alt+T', {})).toMatch(/already/i)       // Trendline's default
    expect(validateOverride('tool:fib', 'Alt+K', { 'tool:rect': 'Alt+K' })).toMatch(/already/i)
    expect(validateOverride('tool:fib', 'Alt+K', { 'tool:fib': 'Alt+K' })).toBe(null) // its own
    expect(validateOverride('nope', 'Alt+K', {})).toMatch(/cannot/i)
    expect(validateOverride('tool:fib', 'Alt+1', {})).toMatch(/elsewhere/)   // the Terminal's panel key
    expect(validateOverride('tool:fib', 'Alt+Z', {})).toMatch(/elsewhere/)   // the Terminal's re-open key
    expect(validateOverride('tool:fib', 'Alt+D', {})).toMatch(/elsewhere/)   // Chrome's address bar
  })
  it('builds a chord → default-key map, skipping anything invalid', () => {
    const m = buildRemap({ 'tool:fib': 'Alt+K', 'tf:D': 'Alt+Shift+9', 'tool:rect': 'K', 'tool:circle': 'Alt+M', bogus: 'Alt+J' })
    expect([...m.keys()].sort()).toEqual(['Alt+K', 'Alt+Shift+9'])
    expect(m.get('Alt+K')).toMatchObject({ code: 'KeyF', alt: true })
    expect(m.get('Alt+Shift+9')).toMatchObject({ code: 'Digit1', key: '1', alt: false })
  })
  it('reads the stored pref defensively', () => {
    expect(readOverrides('{"tool:fib":"Alt+K"}')).toEqual({ 'tool:fib': 'Alt+K' })
    expect(readOverrides({ 'tool:fib': 'Alt+K' })).toEqual({ 'tool:fib': 'Alt+K' })
    expect(readOverrides('nope')).toEqual({})
    expect(readOverrides(null)).toEqual({})
    expect(readOverrides('[1]')).toEqual({})
  })
  it('event init carries both key and code', () => {
    expect(eventInitFor(parseChord('Alt+F'))).toMatchObject({ key: 'f', code: 'KeyF', altKey: true, shiftKey: false, bubbles: true, cancelable: true })
  })
})
