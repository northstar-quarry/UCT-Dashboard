// app/src/pages/charts/FloatingWidgetPanel.test.jsx — a window floating over the board (a floated widget, View Holdings, Custom-Period Sort)
//   F1 while it is open the page does not reload itself (lib/quietReload.js): that it was open, and where, is kept nowhere
import { render, screen } from '@testing-library/react'
import { expect, it } from 'vitest'
import FloatingWidgetPanel from './FloatingWidgetPanel'
import { reloadHolds } from '../../lib/reloadHolds'

it('F1 a floating window holds the page for as long as it is open', () => {
  const { unmount } = render(<FloatingWidgetPanel>{() => <p>holdings</p>}</FloatingWidgetPanel>)
  expect(screen.getByText('holdings')).toBeInTheDocument()
  expect(reloadHolds()).toEqual(['a floating window'])
  unmount()
  expect(reloadHolds()).toEqual([])
})
