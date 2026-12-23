// Lane M (top-tier audit round 2), through the REAL lazy motion.js: a sheet's close hands its backdrop over WHILE IT
// IS STILL IN THE DOCUMENT (the exit animates a copy of it, and the real dialog is gone in the same commit), and a
// flick on the grip or the header dismisses on speed as well as distance. The motion rules themselves are railed in
// motion.test.js; this file proves Sheet.jsx wires them.
import { useState } from 'react'
import { act, createEvent, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, expect, test, vi } from 'vitest'
import Sheet from './Sheet'
import { motion } from './motionLoader'

let anims
const realAnimate = Element.prototype.animate
beforeAll(async () => {
  motion() // the first call fetches the chunk
  await vi.dynamicImportSettled()
  expect(motion()).toBeTruthy()
})
beforeEach(() => {
  // RTL's cleanup unmounts the last test's sheets after our afterEach: their exits leave copies behind.
  copies().forEach((n) => n.remove())
  anims = []
  Element.prototype.animate = function animate(keyframes, opts) {
    const a = { el: this, keyframes, opts, cancel() {}, finish() {}, finished: new Promise(() => {}) }
    anims.push(a)
    return a
  }
})
afterEach(() => {
  Element.prototype.animate = realAnimate
  copies().forEach((n) => n.remove())
  vi.restoreAllMocks()
})

// The exit's copy: inert, hidden and untouchable (an open sheet also marks the page behind it inert and hidden).
const copies = () => [...document.body.children].filter((n) => n.inert && n.style.pointerEvents === 'none')

function Host({ variant = 'bottom-sheet', title, unmount }) {
  const [open, setOpen] = useState(true)
  const sheet = <Sheet open={open} onClose={() => setOpen(false)} title={title} variant={variant}><p>Rows</p></Sheet>
  return (
    <>
      <button onClick={() => setOpen(false)}>close</button>
      <button onClick={() => setOpen(true)}>reopen</button>
      {unmount ? (open && sheet) : sheet}
    </>
  )
}

test('closing through `open`: a copy of the sheet animates away, and the real dialog is gone in the same commit', () => {
  render(<Host />)
  expect(copies()).toHaveLength(0)
  fireEvent.click(screen.getByText('close'))
  expect(screen.queryByRole('dialog')).toBeNull()
  const [copy] = copies()
  expect(copy).toBeTruthy()
  expect(copy.textContent).toContain('Rows')
  expect(anims[0].el).toBe(copy.firstElementChild)
  expect(anims[0].keyframes).toEqual({ transform: 'translateY(100%)' })
})

test('a caller that unmounts its sheet gets the same exit; a modal fades', () => {
  render(<Host unmount variant="modal" />)
  fireEvent.click(screen.getByText('close'))
  expect(copies()).toHaveLength(1)
  expect(anims[0].keyframes).toEqual({ opacity: 0, transform: 'scale(0.97)' })
})

test('reopened while it leaves: the same sheet takes over from its copy', () => {
  render(<Host />)
  fireEvent.click(screen.getByText('close'))
  expect(copies()).toHaveLength(1)
  fireEvent.click(screen.getByText('reopen'))
  expect(copies()).toHaveLength(0)
  expect(screen.getByRole('dialog')).toBeInTheDocument()
})

test('the docked iPad panel closes at once', () => {
  render(<Host variant="docked" />)
  fireEvent.click(screen.getByText('close'))
  expect(copies()).toHaveLength(0)
})

// ── the drag ──
function drag(el, moves, { upAt } = {}) {
  const fire = (type, y, t) => {
    const ev = createEvent[type](el, { clientY: y, pointerId: 1 })
    Object.defineProperty(ev, 'timeStamp', { value: t })
    act(() => { el.dispatchEvent(ev) })
  }
  fire('pointerDown', moves[0][0], moves[0][1])
  for (const [y, t] of moves.slice(1)) fire('pointerMove', y, t)
  const [y, t] = moves[moves.length - 1]
  fire('pointerUp', y, upAt ?? t + 8)
}
const grip = () => document.querySelector('[class*="grip"]')

test('a quick flick on the grip dismisses well short of the distance threshold, and its exit is quicker', () => {
  render(<Host />)
  drag(grip(), [[100, 1000], [110, 1008], [140, 1016]]) // 40 px, 3.75 px/ms on the last move
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(anims[0].opts.duration).toBeLessThan(200)
})

test('CONTROL: the same 40 px dragged slowly springs back', () => {
  render(<Host />)
  drag(grip(), [[100, 1000], [120, 1200], [140, 1400]])
  expect(screen.getByRole('dialog')).toBeInTheDocument()
})

test('the header drags the sheet down too', () => {
  render(<Host title="Header" />)
  drag(screen.getByText('Header').parentElement, [[100, 1000], [300, 1100]])
  expect(screen.queryByRole('dialog')).toBeNull()
})

test('CONTROL: a field in the header is typed in, never dragged', () => {
  render(<Host title={<input aria-label="find" />} />)
  drag(screen.getByLabelText('find'), [[100, 1000], [300, 1100]])
  expect(screen.getByRole('dialog')).toBeInTheDocument()
})
