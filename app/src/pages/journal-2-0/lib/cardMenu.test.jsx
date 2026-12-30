/** A piece hands its menu and its name to its card in the moment it is drawn itself. */
import { useState } from 'react'
import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { createRoot } from 'react-dom/client'
import useBlockHead from '../components/notebook/blocks/blockHead'
import useCardMenu, { CardMenuContext } from './cardMenu'
import { CardHost } from './testing/card.testkit'

const ROWS = [{ label: 'Edit routine', run: () => {} }]
function Piece() {
  useCardMenu(ROWS)
  useBlockHead('Morning routine', null)
  return <p>Read the morning wire</p>
}

const acts = globalThis.IS_REACT_ACT_ENVIRONMENT
afterEach(() => { globalThis.IS_REACT_ACT_ENVIRONMENT = acts })

it('the first picture with the content has the card’s menu and name too, not the next one', async () => {
  globalThis.IS_REACT_ACT_ENVIRONMENT = false            // as in a browser: effects run when they run
  const box = document.body.appendChild(document.createElement('div'))
  const first = new Promise((done) => {
    new MutationObserver(() => {
      if (box.textContent.includes('Read the morning wire')) done([Boolean(box.querySelector('[data-card-menu]')), box.querySelector('[data-card-title]').textContent])
    }).observe(box, { childList: true, subtree: true })
  })
  const root = createRoot(box)
  root.render(<CardHost><Piece /></CardHost>)
  expect(await first).toEqual([true, 'Morning routine'])
  root.unmount()
  box.remove()
})

// The card draws the piece again when it is told of its rows. A piece that builds them anew each time it is drawn (from a
// function the card hands it, say) must not send the two round in circles.
const drawn = vi.fn()
function Fickle({ save, on }) {
  drawn()
  useCardMenu([{ label: 'Heatmap', on, run: () => save('heatmap') }, { label: 'Ratio bars', on: !on, run: () => save('ratio') }])
  return <p>Breadth</p>
}
function Card({ said, on = true }) {
  const [rows, setRows] = useState(null)
  const [n, setN] = useState(0)
  return (
    <CardMenuContext.Provider value={setRows}>
      {rows?.map((r) => <button key={r.label} type="button" aria-pressed={r.on} onClick={() => r.run()}>{r.label}</button>)}
      <button type="button" onClick={() => setN(n + 1)}>draw again</button>
      <Fickle save={(v) => said(`${v} ${n}`)} on={on} />
    </CardMenuContext.Provider>
  )
}
it('rows built anew each time the piece is drawn come to rest, and a row does what the newest ones say', () => {
  const said = vi.fn()
  const { rerender } = render(<Card said={said} />)
  expect(drawn.mock.calls.length).toBeLessThan(5)
  fireEvent.click(screen.getByText('draw again'))
  fireEvent.click(screen.getByText('Ratio bars'))
  expect(said.mock.calls).toEqual([['ratio 1']])           // not what the row said when it was first handed over
  expect(screen.getByText('Heatmap').getAttribute('aria-pressed')).toBe('true')
  rerender(<Card said={said} on={false} />)                // what shows is told again
  expect(screen.getByText('Heatmap').getAttribute('aria-pressed')).toBe('false')
  expect(drawn.mock.calls.length).toBeLessThan(12)
})
