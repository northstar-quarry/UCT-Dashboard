// A screen a link brought (arrival.js), on a computer's boards and on a phone's. The board's first list shows it as a
// visit: nothing the member kept is replaced, and it is over once they change something there or open another board.
import { useCallback, useEffect, useState } from 'react'
import { clearArrivalFromAddress, readArrival } from './arrival'
import { WAITING } from './screenBus'

const LINK_GONE = 'That shared screen could not be opened. It may have been removed.'
const LINK_UNREAD = 'That shared screen could not be opened just now. Reload the page to try again.'

/** `mainList`: the id of the board's first list, or null. `say(text)` must keep its identity. `came` in the answer: the
 *  screen that is visiting, once it has been read, or null. */
export default function useVisit({ mainList, say }) {
  const [arrival, setArrival] = useState(() => readArrival())
  const wait = arrival?.wait
  useEffect(() => {
    if (!wait) return undefined
    let here = true
    wait().then(got => {
      if (!here) return
      setArrival(got)
      if (!got) { clearArrivalFromAddress(); say(LINK_GONE) }
    }, () => { if (here) { setArrival(null); say(LINK_UNREAD) } }) // the link stays in the address
    return () => { here = false }
  }, [wait, say])
  // Read while a widget draws, so it is this render's answer and never the one before.
  const visitFor = useCallback(id => (arrival && id === mainList ? (arrival.wait ? WAITING : arrival) : null), [arrival, mainList])
  const leave = useCallback(() => { setArrival(a => (a ? null : a)); clearArrivalFromAddress() }, [])
  return { came: arrival?.wait ? null : arrival, visitFor, leave, onKept: id => { if (arrival && id === mainList) leave() }, bring: setArrival }
}
