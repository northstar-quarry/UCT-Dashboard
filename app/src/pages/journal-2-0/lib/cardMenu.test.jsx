/** A piece hands its menu and its name to its card in the moment it is drawn itself. */
import { afterEach, expect, it } from 'vitest'
import { createRoot } from 'react-dom/client'
import useBlockHead from '../components/notebook/blocks/blockHead'
import useCardMenu from './cardMenu'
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
