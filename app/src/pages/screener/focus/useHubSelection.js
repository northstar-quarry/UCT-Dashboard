// The list's selected row and the joystick hub's cursor, kept in step both ways where the hub can exist (useHubEligible, the
// gate its own mount uses). Answers that gate: without it the cursor is ignored entirely, no row props and no sync.
import { useEffect, useRef } from 'react'
import { useHubEligible } from '../../../hub/useHubActive'

/** `cursor`: the section hook's (hub/sections/screenerSection.js). `rowsKey`: changes with the list, not with a refresh. */
export default function useHubSelection({ count, rowsKey, index, onSelect, cursor }) {
  const hubOn = useHubEligible()
  const { index: hubIndex, scrubTo } = cursor
  // The cursor has no setIndex; scrubTo(i / (count - 1)) lands exactly on i. A local move (keys, click) or a new screen
  // (reset to row 0) is written into the cursor; a cursor move from the pad is written into the selection. A new screen
  // wins over the cursor's follow-the-ticker.
  const sync = useRef({ sel: index, hub: hubIndex, key: rowsKey })
  useEffect(() => {
    const prev = sync.current
    sync.current = { sel: index, hub: hubIndex, key: rowsKey }
    if (!hubOn || !count || index === hubIndex) return
    if (prev.key !== rowsKey || prev.sel !== index) scrubTo?.(count > 1 ? index / (count - 1) : 0)
    else if (prev.hub !== hubIndex && hubIndex >= 0) onSelect(hubIndex)
  }, [hubOn, index, hubIndex, rowsKey, count, scrubTo, onSelect])
  return hubOn
}
