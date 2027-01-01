// Who has the keyboard, on every page of the Journal. The browser takes it from a button that is switched off while it works, and from
// whatever had it when that goes: then nobody has it, Escape no longer closes the window, and Tab starts again at the top of the page.
//   * What was switched off gets it back once it is on again, unless the member has gone on meanwhile.
//   * Until then, and when what had it is gone for good, the window it stood in has it.
// A question that comes up in between (may AI read this?) is not going on: it closes, and the button it was asked for is still waiting.
// Loaded once the page stands (JournalLayout.jsx): the Notebook's first load has a limit.

const windowOf = (el) => el?.closest?.('[role="dialog"]') || null
const nobodyHasIt = () => !document.activeElement || document.activeElement === document.body
/** On a phone a field that gets the keyboard back brings up the one on the screen, over what the member is reading. */
const bringsOneUp = (el) => el.matches('input, textarea, select') && !!window.matchMedia?.('(pointer: coarse)')?.matches

/** Starts it, for the whole page; answers how to stop it. */
export default function keepKeyboard() {
  let at = null          // what has it, or had it last …
  let home = null        // … and the window that stands in
  let owed = null        // what was switched off while it had it
  let giving = false
  const give = (el) => { giving = true; el.focus({ preventScroll: true }); giving = false }

  const look = () => {
    if (at?.disabled) owed = at      // it may still be `activeElement` here: the browser takes the keyboard away with the next drawing
    if (owed && !owed.isConnected) owed = null
    if (owed && !owed.disabled) {
      const back = owed
      owed = null
      if ((nobodyHasIt() || document.activeElement === windowOf(back)) && !bringsOneUp(back)) { give(back); follow(back) }
    }
    if (home?.isConnected && document.activeElement !== home && (nobodyHasIt() || at?.disabled)) give(home)
  }
  const watch = new MutationObserver(look)
  function follow(el) {
    at = el
    home = windowOf(el)
    watch.disconnect()
    for (const one of [at, owed]) if (one) watch.observe(one, { attributes: true, attributeFilter: ['disabled'] })
    if (home) watch.observe(home, { subtree: true, childList: true, attributes: true, attributeFilter: ['disabled', 'hidden', 'style'] })
  }

  const onFocus = ({ target }) => {
    if (giving) return
    if (owed && target !== windowOf(owed) && windowOf(target) === windowOf(owed)) owed = null
    follow(target)
  }
  // A press is going on too; one beside the window leaves the keyboard to the page.
  const onPress = ({ target }) => {
    if (owed && windowOf(target) === windowOf(owed)) owed = null
    if (home && !home.contains(target)) follow(null)
  }
  if (!nobodyHasIt()) follow(document.activeElement)      // had before this was here
  document.addEventListener('focusin', onFocus)
  document.addEventListener('pointerdown', onPress, true)
  return () => {
    watch.disconnect()
    document.removeEventListener('focusin', onFocus)
    document.removeEventListener('pointerdown', onPress, true)
  }
}
