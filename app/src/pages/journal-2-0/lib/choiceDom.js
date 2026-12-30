/**
 * A `ChoiceMenu` mounted into a plain DOM element, for a ProseMirror node view written as DOM (the code block's language): the one
 * "pick one" control, never the browser's own list. Rendered and torn down as `uiconDom.js` does an icon, for the same reasons.
 */
import { createElement } from 'react'
import { flushSync } from 'react-dom'
import { createRoot } from 'react-dom/client'
import ChoiceMenu from '../../../components/chart/ChoiceMenu'

export function mountChoice(container) {
  const root = createRoot(container)
  let alive = true
  return {
    update(props) {
      if (!alive) return
      const el = createElement(ChoiceMenu, props)
      try {
        flushSync(() => root.render(el))
      } catch {
        root.render(el) // already inside a React commit: render on its own schedule
      }
    },
    destroy() {
      if (!alive) return
      alive = false
      queueMicrotask(() => { try { root.unmount() } catch { /* already gone */ } })
    },
  }
}
