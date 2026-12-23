import { useEffect, useRef, useState } from 'react'

/** Functions that never change identity and always call the newest render's: what a memoized child, or a widget
 *  beside this one, can hold. `now`: { name: fn }, the same names every render. */
export default function useActs(now) {
  const ref = useRef(now)
  useEffect(() => { ref.current = now })
  const [acts] = useState(() => Object.fromEntries(Object.keys(now).map(k => [k, (...a) => ref.current[k]?.(...a)])))
  return acts
}
