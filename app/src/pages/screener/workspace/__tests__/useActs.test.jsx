import { useLayoutEffect } from 'react'
import { render } from '@testing-library/react'
import { expect, it } from 'vitest'
import useActs from '../useActs'

// What a press finds the moment its row is on the page: this reads as soon as the drawing is there, before any later effect.
const heard = []
function List({ rows }) {
  const acts = useActs({ press: i => rows[i] })
  useLayoutEffect(() => { heard.push(acts.press(0)) })
  return null
}
it('a press on rows that were only just drawn finds those rows, not the ones before them', () => {
  const { rerender } = render(<List rows={[]} />)
  rerender(<List rows={['LLY']} />)
  expect(heard).toEqual([undefined, 'LLY'])
})
it('hands out the same functions every time, so nothing that holds one is drawn again', () => {
  const seen = []
  function Holder({ n }) { const acts = useActs({ n: () => n }); useLayoutEffect(() => { seen.push(acts, acts.n) }); return null }
  const { rerender } = render(<Holder n={1} />)
  rerender(<Holder n={2} />)
  expect(seen[2]).toBe(seen[0])
  expect(seen[3]).toBe(seen[1])
  expect(seen[3]()).toBe(2)
})
