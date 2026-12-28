// The dot between two short facts gets room; the words, and what is read out, stay as they were typed.
import { render, screen } from '@testing-library/react'
import { expect, test } from 'vitest'
import Facts from '../Facts'

const dots = el => el.querySelectorAll('[class*="dot"]').length

test('the text is the text that was given, with each dot in a part of its own', () => {
  const { container } = render(<Facts text="Extended · Biotechnology · 12.2%" />)
  expect(container.textContent).toBe('Extended · Biotechnology · 12.2%')
  expect(dots(container)).toBe(2)
})
test('a button reads out as if its dot had been typed', () => {
  render(<button><Facts text="Live · 3:42 PM" /></button>)
  expect(screen.getByRole('button', { name: 'Live · 3:42 PM' })).toBeInTheDocument()
})
test('one fact is only its text, and nothing is nothing', () => {
  const { container, rerender } = render(<Facts text="Biotechnology" />)
  expect(container.innerHTML).toBe('Biotechnology')
  rerender(<Facts text="" />)
  expect(container.innerHTML).toBe('')
})
test('on several lines each fact is one part, so a line breaks between two of them; a tip is the first one\'s only', () => {
  const { container } = render(<Facts wrap tip="Climax Top" text="Exhaustion run · Volume 0.1x avg · Day 8" />)
  expect(container.textContent).toBe('Exhaustion run · Volume 0.1x avg · Day 8')
  const parts = [...container.firstChild.children]
  expect(parts.map(p => p.textContent)).toEqual(['Exhaustion run', ' · Volume 0.1x avg', ' · Day 8'])
  expect(parts.map(p => p.getAttribute('title'))).toEqual(['Climax Top', null, null])
})
