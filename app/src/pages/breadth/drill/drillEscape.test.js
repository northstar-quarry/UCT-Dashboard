import { afterEach, expect, test, vi } from 'vitest'
import { headerMenuOwnsEscape, watchHeaderMenuEscape } from './drillEscape'

let stop = () => {}
afterEach(() => { stop(); document.body.innerHTML = '' })

test('two watchers share one binding; it lasts until the last one stops', () => {
  const a = watchHeaderMenuEscape()
  const b = watchHeaderMenuEscape()   // the enlarged chart inside the drill window: a second live binding would throw
  document.body.innerHTML = '<div role="menu" aria-label="Chart type"></div>'
  a(); a()
  press()
  expect(headerMenuOwnsEscape()).toBe(true)
  b()
  expect(headerMenuOwnsEscape()).toBe(false)
  press()
  expect(headerMenuOwnsEscape()).toBe(false)
})

const press = () => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))

test('a header menu that closes itself before the window hears the key still owns that Escape', () => {
  const closeWindow = vi.fn()
  const onWindow = (e) => { if (!headerMenuOwnsEscape()) closeWindow() }
  const unwatch = watchHeaderMenuEscape()
  window.addEventListener('keydown', onWindow)
  document.body.innerHTML = '<div role="menu" aria-label="Chart type"></div>'
  // the menu's own listener is on `document`, ahead of the window's: the menu is already gone when the window asks
  const menuCloses = () => { document.body.innerHTML = '' }
  document.addEventListener('keydown', menuCloses)
  stop = () => { unwatch(); window.removeEventListener('keydown', onWindow); document.removeEventListener('keydown', menuCloses) }
  press()
  expect(closeWindow).not.toHaveBeenCalled()
  press()   // nothing open now: the window's
  expect(closeWindow).toHaveBeenCalledTimes(1)
})
