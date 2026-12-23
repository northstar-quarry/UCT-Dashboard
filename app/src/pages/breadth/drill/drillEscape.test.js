import { afterEach, expect, test, vi } from 'vitest'
import { headerMenuOwnsEscape, watchHeaderMenuEscape } from './drillEscape'

let stop = () => {}
afterEach(() => { stop(); document.body.innerHTML = '' })
const press = () => document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))

test('a header menu that closes itself before the window hears the key still owns that Escape', () => {
  const closeWindow = vi.fn()
  const onWindow = (e) => { if (!headerMenuOwnsEscape(e)) closeWindow() }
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
