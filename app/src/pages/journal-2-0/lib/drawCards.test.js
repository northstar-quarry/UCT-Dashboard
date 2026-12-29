// A picture or a print of a whole note needs the cards that are far below the screen drawn too.
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { DRAW_CARDS, drawCards } from './drawCards'

let root
beforeEach(() => { vi.useFakeTimers(); root = document.createElement('div'); document.body.appendChild(root) })
afterEach(() => { vi.useRealTimers(); root.remove() })

const waiting = (html) => { root.innerHTML = html; return root.firstElementChild }
/** Runs `drawCards` for `ms`, and says whether it was done by then. */
async function doneAfter(ms, longest) {
  let done = false
  const all = drawCards(root, longest).then(() => { done = true })
  await vi.advanceTimersByTimeAsync(ms)
  return { done: () => done, all }
}

describe('drawCards', () => {
  it('asks every card to draw itself', async () => {
    const asked = vi.fn()
    window.addEventListener(DRAW_CARDS, asked)
    await drawCards(root)
    window.removeEventListener(DRAW_CARDS, asked)
    expect(asked).toHaveBeenCalledTimes(1)
  })

  it('a note whose cards are all drawn waits for nothing', async () => {
    waiting('<div data-widget-embed-view="chart"><canvas></canvas></div>')
    expect((await doneAfter(0)).done()).toBe(true)
  })

  it.each([
    ['a frame that is not a card yet', '<div data-card-waiting=""></div>'],
    ['a widget that says it is busy', '<div data-widget-embed-view="news"><div aria-busy="true"></div></div>'],
    ['a widget that names its loading', '<div data-widget-embed-view="chart"><i aria-label="Loading chart"></i></div>'],
    ['a widget with a spinner', '<div data-widget-embed-view="chart"><i class="_Spinner_a1"></i></div>'],
  ])('waits for %s, and a moment more for a chart to paint its bars', async (_, html) => {
    waiting(html)
    const { done, all } = await doneAfter(3000)
    expect(done()).toBe(false)
    root.innerHTML = '<div data-widget-embed-view="chart"></div>'
    await vi.advanceTimersByTimeAsync(150 + 399)
    expect(done()).toBe(false)
    await vi.advanceTimersByTimeAsync(150)
    expect(done()).toBe(true)
    await all
  })

  it('a card whose data does not come is taken as it is: it does not wait for ever', async () => {
    waiting('<div data-card-waiting=""></div>')
    expect((await doneAfter(1000 + 150 + 400, 1000)).done()).toBe(true)
  })

  it('CONTROL: a busy sign outside a card is not waited for', async () => {
    waiting('<div aria-busy="true"></div>')
    expect((await doneAfter(0)).done()).toBe(true)
  })
})
