// ⭐⭐ (2026-12-14, set d relative_strength-D003 / pine_edit-D003) The Indicators tab draws a date, a session and a Pine
// `input.time` setting as controls: it drew only their labels, so a start date or a session window could not be changed.
import { describe, it, expect, vi } from 'vitest'
import { render, fireEvent } from '@testing-library/react'
import { InspectorWhenBox } from './ChartSettingsIndicators'
import { fieldFromInput } from './indicatorRegistry'
import { DATE_INPUT_PATTERN } from './engine/defSchema'

const styles = new Proxy({}, { get: (_, k) => (typeof k === 'string' ? k : undefined) })
const box = (field, value) => {
  const onCommit = vi.fn()
  const r = render(<InspectorWhenBox field={field} value={value} inert={{}} styles={styles} idBase="x" onCommit={onCommit} />)
  return { input: r.container.querySelector('input'), onCommit }
}

describe('a date, a session and an instant are controls in the Indicators tab', () => {
  it('the registry gives a script date setting the date type this tab now draws', () => {
    expect(fieldFromInput({ key: 'start', type: 'string', pattern: DATE_INPUT_PATTERN, label: 'Start date' }).type).toBe('date')
  })
  it('a date is a date picker that writes the day', () => {
    const { input, onCommit } = box({ key: 'start', label: 'Start date', type: 'date' }, '2024-01-02')
    expect(input.type).toBe('date')
    fireEvent.change(input, { target: { value: '2025-03-04' } })
    expect(onCommit).toHaveBeenCalledWith('2025-03-04')
  })
  it('a session is written on Enter, and only when it reads as a session', () => {
    const { input, onCommit } = box({ key: 'sess', label: 'Session', type: 'session' }, '0930-1600')
    fireEvent.change(input, { target: { value: '0930-1' } }); fireEvent.keyDown(input, { key: 'Enter' })
    expect(onCommit).not.toHaveBeenCalled()
    fireEvent.change(input, { target: { value: '0930-1030' } }); fireEvent.keyDown(input, { key: 'Enter' })
    expect(onCommit).toHaveBeenCalledWith('0930-1030')
  })
  it('an instant is a date-and-time picker in UTC', () => {
    const { input, onCommit } = box({ key: 't', label: 'From', type: 'datetime' }, Date.UTC(2024, 0, 2, 14, 30))
    expect(input.type).toBe('datetime-local')
    fireEvent.change(input, { target: { value: '2025-03-04T15:00' } })
    expect(onCommit).toHaveBeenCalledWith(Date.UTC(2025, 2, 4, 15, 0))
  })
})

// ⭐⭐ THE CENSUS THAT WAS MISSING: every field type `indicatorRegistry.fieldOfInput` can give a row has a branch in this tab.
// `date`, `session` and `datetime` had none, so three kinds of setting drew as a bare label and nothing failed.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

describe('every setting type the registry gives a row is drawn by the Indicators tab', () => {
  const here = dirname(fileURLToPath(import.meta.url))
  const registry = readFileSync(join(here, 'indicatorRegistry.js'), 'utf8')
  const tab = readFileSync(join(here, 'ChartSettingsIndicators.jsx'), 'utf8')
  const body = registry.slice(registry.indexOf('function fieldOfInput('), registry.indexOf('\n}\n', registry.indexOf('function fieldOfInput(')))
  const given = [...new Set([...body.matchAll(/type: '([a-z]+)'/g)].map((m) => m[1]))]
  it('reads the types it promises', () => {
    expect(given).toEqual(expect.arrayContaining(['color', 'toggle', 'select', 'number', 'date', 'session', 'datetime']))
  })
  it.each(given)('%s', (t) => {
    expect(tab.includes(`f.type === '${t}'`), `ChartSettingsIndicators.jsx draws no control for a '${t}' row`).toBe(true)
  })
})
