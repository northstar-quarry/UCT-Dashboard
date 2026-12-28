// The room between a list's last quick control and the counts beside it ("Min RS Rating 80", "7 new") is the control's.
import { render, screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import ControlMenus from '../ControlMenus'

const control = (id, label) => ({ id, label, keys: [id], options: [{ id: 'all', label: 'All', filters: [] }] })
const draw = more => render(<ControlMenus controls={[control('show', 'Show'), control('rs', 'Min RS Rating')]} filters={{}} sort={null} onChoose={() => {}} onReset={() => {}} {...more} />)
const has = (name, cls) => screen.getByRole('button', { name: new RegExp(`^${name}`) }).classList.contains(cls)

test('only the last control carries the class for what stands beside it', () => {
  draw({ lastClass: 'beside' })
  expect([has('Show', 'beside'), has('Min RS Rating', 'beside')]).toEqual([false, true])
})
test('with nothing beside them, none does', () => {
  draw()
  expect(screen.getAllByRole('button').some(b => /beside|undefined/.test(b.className))).toBe(false)
})
test('a rating is named in full, with the word a narrow list can do without in a part of its own', () => {
  draw()
  const button = screen.getByRole('button', { name: /^Min RS/ })
  expect(button).toHaveTextContent(/^Min RS Rating All$/)
  expect(button).toHaveAccessibleName(/^Min RS Rating: All/)
  expect([...button.querySelectorAll('span')].map(s => s.textContent)).toContain(' Rating')
})
