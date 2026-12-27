import { render, screen, fireEvent } from '@testing-library/react'
import { vi, test, expect } from 'vitest'
import FilterControl from './FilterControl'

const f = { key: 'rs_rank', label: 'RS Rank', type: 'range', allow_custom: true,
  presets: [{ label: 'Any' }, { label: '≥ 80', op: 'gte', min: 80 }, { label: '≥ 90', op: 'gte', min: 90 }] }

test('buttons presentation sets a preset', () => {
  const onChange = vi.fn()
  render(<FilterControl filter={f} value={null} onChange={onChange} presentation="buttons" />)
  fireEvent.click(screen.getByRole('button', { name: '≥ 90' }))
  expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ op: 'gte', min: 90 }))
})
test('the active preset is pressed; Any clears', () => {
  const onChange = vi.fn()
  render(<FilterControl filter={f} value={{ op: 'gte', min: 80 }} onChange={onChange} presentation="buttons" />)
  expect(screen.getByRole('button', { name: '≥ 80' })).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getByRole('button', { name: '≥ 90' })).toHaveAttribute('aria-pressed', 'false')
  fireEvent.click(screen.getByRole('button', { name: 'Any' }))
  expect(onChange).toHaveBeenCalledWith(null)
})
test('Any is pressed when nothing is set', () => {
  render(<FilterControl filter={f} value={null} onChange={vi.fn()} presentation="buttons" />)
  expect(screen.getByRole('button', { name: 'Any' })).toHaveAttribute('aria-pressed', 'true')
})
test('Custom opens the min and max inputs', () => {
  render(<FilterControl filter={f} value={null} onChange={vi.fn()} presentation="buttons" />)
  fireEvent.click(screen.getByRole('button', { name: 'Custom…' }))
  expect(screen.getByLabelText('RS Rank min')).toBeInTheDocument()
})
test('default presentation is still a select', () => {
  render(<FilterControl filter={f} value={null} onChange={vi.fn()} />)
  expect(screen.getByRole('combobox')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: '≥ 90' })).toBeNull()
})
test('a value matching no preset shows Custom pressed with the min/max inputs', () => {
  render(<FilterControl filter={f} value={{ op: 'between', min: 70, max: 95 }} onChange={vi.fn()} presentation="buttons" />)
  expect(screen.getByRole('button', { name: 'Custom…' })).toHaveAttribute('aria-pressed', 'true')
  expect(screen.getByRole('button', { name: 'Any' })).toHaveAttribute('aria-pressed', 'false')
  expect(screen.getByLabelText('RS Rank min')).toHaveValue(70)
})
test.each([
  ['no value today', {}, 'No stock has a value for this today.'],
  ['a live-only column', { live_only: true }, 'Fills during the session, from 9:45 ET.'],
  ['an extended-hours column', { live_only: true, premarket_only: true }, 'Fills before the open and after the close.'],
])('a filter nothing can match says so, in both presentations: %s', (_name, extra, text) => {
  const empty = { ...f, ...extra, distribution: { refused: 'no_data', universe: 11000 } }
  const { unmount } = render(<FilterControl filter={empty} value={null} onChange={vi.fn()} presentation="buttons" />)
  expect(screen.getByRole('group', { name: 'RS Rank' })).toHaveAccessibleDescription(text)
  unmount()
  render(<FilterControl filter={empty} value={null} onChange={vi.fn()} />)
  expect(screen.getByRole('combobox', { name: 'RS Rank' })).toHaveAccessibleDescription(text)
})
test('a filter with values, one only too thin to describe, or a table with no stocks at all: it says nothing', () => {
  for (const distribution of [undefined, { refused: 'no_data', universe: 0 }, { p50: 50 }, { refused: 'below_coverage_floor' }, { refused: 'binary' }]) {
    const { container, unmount } = render(<FilterControl filter={{ ...f, distribution }} value={null} onChange={vi.fn()} />)
    expect(container.textContent).not.toMatch(/No stock has a value|Fills/)
    unmount()
  }
})
