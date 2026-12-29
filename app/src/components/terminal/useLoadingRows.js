// UCT Terminal: a panel's rows that load a ticker into the linked panels (`data-loads="NVDA"` on what is clicked), heard once on the panel's
// body: the one a mouse rests on or presses is drawn ahead by the group's charts (components/chart/soloPrime.js soloRowPath, 2026-12-28).
// Spread what this returns on the body. `linkedSym`: what the panel's group shows now.
import { useLayoutEffect, useRef, useState } from 'react'
import { useListPointer } from '../chart/useRowAsk'
import { soloRowPath } from '../chart/soloPrime'

const rowUnder = (el) => el.closest?.('[data-loads]')?.dataset.loads || null

export default function useLoadingRows(linkedSym) {
  const linked = useRef(linkedSym)
  useLayoutEffect(() => { linked.current = linkedSym })
  const [path] = useState(() => soloRowPath(() => linked.current))
  return useListPointer(path, rowUnder)
}
