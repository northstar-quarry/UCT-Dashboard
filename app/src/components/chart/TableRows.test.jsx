import { describe, it, expect, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import TableRows from './TableRows'
import ChartSettingsModal from './ChartSettingsModal'
import { mergeChartSettings } from './chartDefaults'
import { noteTables } from './engine/drawnTables'
import { addInstance } from './engine/instanceControls'
import * as registry from './engine/nativeRegistry'

const at = (...homes) => ({ tables: homes.map((position) => ({ position, cells: [{}] })) })
const show = (presentation, onWrite = vi.fn()) => { render(<TableRows inst={{ instanceId: 'i1', presentation }} label="Stats" styles={{}} onWrite={onWrite} />); return onWrite }

describe('a table in the settings panel', () => {
  it('no table drawn: no row; drawn later: its rows appear', () => {
    show()
    expect(screen.queryByRole('switch')).toBeNull()
    act(() => noteTables('i1', at('top_right')))
    expect(screen.getByRole('combobox', { name: 'Stats Table position' }).value).toBe('top_right')
    act(() => noteTables('i1', at()))
    expect(screen.queryByRole('switch')).toBeNull()
  })
  it('hides, shows, moves and puts back; two tables are told apart by where they stand', () => {
    act(() => noteTables('i1', at('top_right', 'bottom_left')))
    const write = show({ tables: { top_right: { position: 'middle_center' }, bottom_left: { hidden: true } } })
    const place = screen.getByRole('combobox', { name: 'Stats Table (top right) position' })
    expect(place.value).toBe('middle_center')
    fireEvent.change(place, { target: { value: 'top_left' } })
    fireEvent.change(place, { target: { value: 'top_right' } })
    fireEvent.click(screen.getByRole('switch', { name: 'Stats Table (top right) shown' }))
    const other = screen.getByRole('switch', { name: 'Stats Table (bottom left) shown' })
    expect(other.getAttribute('aria-checked')).toBe('false')
    fireEvent.click(other)
    expect(write.mock.calls).toEqual([['top_right', 'position', 'top_left'], ['top_right', 'position', null],
      ['top_right', 'hidden', true], ['bottom_left', 'hidden', null]])
  })
})

describe('in the real settings window', () => {
  it('an indicator whose table the chart drew gets its rows, and a change is written to that instance', () => {
    const cs = addInstance(mergeChartSettings(JSON.stringify({})), 'rsi', registry)
    const id = cs.indicatorInstances.at(-1).instanceId
    const onChange = vi.fn()
    act(() => noteTables(id, at('top_right')))
    render(<ChartSettingsModal open settings={cs} onChange={onChange} scrollTo={`ind:${id}`} />)
    fireEvent.change(screen.getByRole('combobox', { name: /Table position$/ }), { target: { value: 'bottom_left' } })
    expect(onChange.mock.calls.at(-1)[0].indicatorInstances.find((i) => i.instanceId === id).presentation.tables)
      .toEqual({ top_right: { position: 'bottom_left' } })
  })
})
