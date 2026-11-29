// The desktop nav's backdrop dim follows the pointer over the sidebar nav through `data-nav-open`, set by the shell's
// pointerover/pointerout, never through `.shell:has(nav:hover)` (a `:has()` over the whole app; rail:
// styles/hasOverBoardSubtree.test.js).
import { it, expect } from 'vitest'
import { fireEvent } from '@testing-library/react'
import { renderWithProviders } from '../test-utils'
import Layout from './Layout'
import styles from './Layout.module.css'

it('the scrim is marked while the pointer is over the nav, and cleared when it leaves (to the page or off the window)', () => {
  const { container, getByText } = renderWithProviders(<Layout><button type="button">Page control</button></Layout>)
  const nav = container.querySelector('nav[data-testid="nav-sidebar"]')
  const scrim = container.querySelector('.' + styles.navScrim)
  expect(nav).toBeTruthy()
  expect(scrim).toBeTruthy()
  const inside = nav.querySelector('a, button') || nav
  const page = getByText('Page control')
  expect(scrim.hasAttribute('data-nav-open')).toBe(false)
  fireEvent.pointerOver(inside, { relatedTarget: page })
  expect(scrim.hasAttribute('data-nav-open')).toBe(true)
  fireEvent.pointerOut(inside, { relatedTarget: nav })           // moving within the nav keeps it
  expect(scrim.hasAttribute('data-nav-open')).toBe(true)
  fireEvent.pointerOut(inside, { relatedTarget: page })
  expect(scrim.hasAttribute('data-nav-open')).toBe(false)
  fireEvent.pointerOver(inside, { relatedTarget: null })
  fireEvent.pointerOut(inside, { relatedTarget: null })          // off the window
  expect(scrim.hasAttribute('data-nav-open')).toBe(false)
  fireEvent.pointerOver(page, { relatedTarget: null })           // the page alone never marks it
  expect(scrim.hasAttribute('data-nav-open')).toBe(false)
})
