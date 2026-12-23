// The open list of a phone's board, on the joystick hub: the pad steps the list's selected stock, and its screens door
// opens the list's own screen menu. Handed to the Results widget through the board (`phone.Hub`, `phone.List`), so a
// computer's board loads none of it.
import { createContext, useContext, useMemo } from 'react'
import useScreenerHubSection from '../../../../hub/sections/screenerSection'
import ResultList from '../../focus/ResultList'
import useHubSelection from '../../focus/useHubSelection'
import useActs from '../useActs'

const Pad = createContext(null)

export function Hub({ rows, rowsKey, index, onSelect, filters, prices, hasMore, onLoadMore, busy, onScreens, children }) {
  const acts = useActs({ onLoadMore, onScreens })
  const { resultsRef, hubMount, cursor } = useScreenerHubSection({ displayRows: rows, filters, prices, hasMore, loadMore: acts.onLoadMore, onOpenScans: acts.onScreens, busy })
  const on = useHubSelection({ count: rows.length, rowsKey, index, onSelect, cursor })
  const itemProps = on ? cursor.itemProps : undefined
  const pad = useMemo(() => ({ resultsRef, itemProps }), [resultsRef, itemProps])
  return <Pad.Provider value={pad}>{children}{hubMount}</Pad.Provider>
}

export function List(props) {
  const { resultsRef, itemProps } = useContext(Pad)
  return <ResultList ref={resultsRef} itemProps={itemProps} {...props} />
}
