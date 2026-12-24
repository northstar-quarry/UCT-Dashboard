// A flag written while a useFlagged consumer is mounting (after its first render, before its effect subscribes) must
// still reach it. The Screener's first Shift+F mounts the Flagged button in the list head at that moment, and the
// button sometimes never showed (FocusScreener.pane.test.jsx B13, red on master on a loaded runner, 2026-12-22).
import { render, screen } from '@testing-library/react'
import { useLayoutEffect } from 'react'
import { beforeEach, expect, test } from 'vitest'
import { useFlagged } from './useFlagged'
import { writeFlagged } from './flaggedStore'

beforeEach(() => localStorage.clear())

function Count() {
  const { flagged } = useFlagged()
  return <span data-testid="count">{flagged.length}</span>
}
// A layout effect runs in the same commit as Count's first render and BEFORE Count's passive effect subscribes, so its
// write's event is dispatched while nobody in Count is listening yet.
function WriterInSameCommit() {
  useLayoutEffect(() => { writeFlagged(['MU']) }, [])
  return null
}

test('a flag written between a consumer\'s first render and its subscription is shown', () => {
  render(<><Count /><WriterInSameCommit /></>)
  expect(screen.getByTestId('count').textContent).toBe('1')
})

test('control: a consumer mounted with nothing flagged shows none', () => {
  render(<Count />)
  expect(screen.getByTestId('count').textContent).toBe('0')
})
