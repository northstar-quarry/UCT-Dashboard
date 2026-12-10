// A Journal page's single-letter shortcuts (t = add trade, c = columns, a = add position) belong to the page
// that is on screen alone. On a board several of those pages can sit side by side as widgets, where one key
// would act on all of them at once (c toggled two column pickers), so inside a board part they are off.
import { createContext, useContext } from 'react'
import { useHotkeys } from 'react-hotkeys-hook'

export const BoardPartContext = createContext(false)

export default function useTabHotkey(keys, fn) {
  const inPart = useContext(BoardPartContext)
  useHotkeys(keys, fn, { enabled: !inPart }, [inPart, fn])
}
