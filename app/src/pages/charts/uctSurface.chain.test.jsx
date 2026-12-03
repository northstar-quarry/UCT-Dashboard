// ⚡ (2026-12-01, the owner board's scoreboard 46714318726: the header's surface read was ~3 ms of every watchlist click,
// its computed-style reads forcing the board's style at the start of each frame) a widget's own rows and live values
// below the first-child chain schedule no surface read; the root, the chain and the document theme do.
import { render, act } from '@testing-library/react'
import { useRef } from 'react'
import { vi, test, expect, beforeEach, afterEach } from 'vitest'
import { useBodySurface } from './uctSurface'

let rafs = 0
beforeEach(() => { rafs = 0; vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => { rafs += 1; return rafs }) ; vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {}) })
afterEach(() => { vi.restoreAllMocks() })

function Host() {
  const ref = useRef(null)
  useBodySurface(ref, true, 'k')
  return (
    <div ref={ref} data-testid="body">
      <div data-testid="c1" style={{ background: 'rgb(1, 2, 3)' }}>
        <div data-testid="c2">
          <ul data-testid="rows"><li>a</li><li data-testid="row">b</li></ul>
        </div>
      </div>
    </div>
  )
}
const flush = () => act(async () => { await Promise.resolve(); await Promise.resolve() })

test('rows off the chain schedule no read; a chain node and the app theme do', async () => {
  // a host whose first read already ran: the mocked rAF calls back at once
  window.requestAnimationFrame.mockImplementation((fn) => { rafs += 1; fn(0); return 0 })
  const { getByTestId } = render(<Host />)
  await flush()
  const base = rafs
  // a row off the first-child chain: its text, class, style, and a new row
  const row = getByTestId('row')
  row.textContent = 'changed'; row.className = 'x'; row.setAttribute('style', 'color: red')
  row.appendChild(document.createElement('span'))
  await flush()
  expect(rafs - base, 'a row off the chain').toBe(0)
  getByTestId('c1').setAttribute('style', 'background: rgb(9, 9, 9)')
  await flush()
  expect(rafs - base, 'the first canvas node').toBe(1)
  document.documentElement.setAttribute('data-theme', 'light')
  await flush()
  expect(rafs - base, 'the app theme').toBe(2)
  document.documentElement.removeAttribute('data-theme')
})
