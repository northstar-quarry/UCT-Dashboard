import { describe, it, expect } from 'vitest'
import { render, act } from '@testing-library/react'
import { useRef, useState } from 'react'
import { frameHeld, useFrameHold } from './frameHold'

function Frame({ on = true }) {
  const ref = useRef(null)
  const [open, setOpen] = useState(false)
  useFrameHold(ref, on)
  return (
    <div ref={ref} data-testid="frame">
      <button data-testid="menu" aria-haspopup="menu" aria-expanded={open ? 'true' : 'false'} onClick={() => setOpen((v) => !v)}>m</button>
    </div>
  )
}

const tick = () => new Promise((r) => setTimeout(r, 0))

describe('the hover bars keep-open state (data-uct-hold)', () => {
  it('frameHeld: an open menu trigger inside holds, a closed one does not', () => {
    const el = document.createElement('div')
    el.innerHTML = "<button aria-haspopup='menu' aria-expanded='false'></button>"
    expect(frameHeld(el)).toBe(false)
    el.firstChild.setAttribute('aria-expanded', 'true')
    expect(frameHeld(el)).toBe(true)
    expect(frameHeld(null)).toBe(false)
  })

  it('the frame carries data-uct-hold while its menu is open, and drops it when the menu closes', async () => {
    const { getByTestId } = render(<Frame />)
    const frame = getByTestId('frame')
    expect(frame.hasAttribute('data-uct-hold')).toBe(false)
    await act(async () => { getByTestId('menu').click(); await tick() })
    expect(frame.hasAttribute('data-uct-hold')).toBe(true)
    await act(async () => { getByTestId('menu').click(); await tick() })
    expect(frame.hasAttribute('data-uct-hold')).toBe(false)
  })

  it('off: never sets the attribute', async () => {
    const { getByTestId } = render(<Frame on={false} />)
    await act(async () => { getByTestId('menu').click(); await tick() })
    expect(getByTestId('frame').hasAttribute('data-uct-hold')).toBe(false)
  })
})
