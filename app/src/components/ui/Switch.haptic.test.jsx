// Lane SH haptics audit: a flip is felt as one selection tick (iOS UISwitch's own feel), never when the caller
// cancelled the click.
import { it, expect, vi, afterEach } from 'vitest'
import { render, fireEvent, cleanup } from '@testing-library/react'

const H = vi.hoisted(() => ({ tap: vi.fn() }))
vi.mock('../mobile/haptics', () => ({ tap: H.tap, default: { tap: H.tap } }))
const { default: Switch } = await import('./Switch')

afterEach(() => { cleanup(); H.tap.mockReset() })

it('one selection tick per flip, after the caller ran', () => {
  const order = []
  H.tap.mockImplementation(() => order.push('tap'))
  const el = render(<Switch checked={false} onClick={() => order.push('caller')} />).container.firstChild
  fireEvent.click(el)
  expect(order).toEqual(['caller', 'tap'])
})

it('nothing when the caller cancels the click', () => {
  const el = render(<Switch checked onClick={(e) => e.preventDefault()} />).container.firstChild
  fireEvent.click(el)
  expect(H.tap).not.toHaveBeenCalled()
})
