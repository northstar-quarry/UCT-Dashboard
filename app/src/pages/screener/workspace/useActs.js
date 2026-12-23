import { useLayoutEffect, useRef, useState } from 'react'

/** Functions that never change identity and always call the newest render's: what a memoized child, or a widget
 *  beside this one, can hold. `now`: { name: fn }, the same names every render. */
export default function useActs(now) {
  const ref = useRef(now)
  useLayoutEffect(() => { ref.current = now }) // with the drawing, not after it: a press on rows just drawn must find those rows
  const [acts] = useState(() => Object.fromEntries(Object.keys(now).map(k => [k, (...a) => ref.current[k]?.(...a)])))
  return acts
}
