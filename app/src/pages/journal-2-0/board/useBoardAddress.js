// The address and the open board, kept in step (sections.js holds the rules). An address the member arrives at opens
// its board; opening a board puts its address in the bar, so Back, a reload and a shared link all land where they were.
import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { useLocation, useNavigate, useNavigationType } from 'react-router-dom'
import { currentBoard } from './boardModel'
import { addressOf, boardFor, pathOf } from './sections'
import { useArrival } from './useNamedPiece'

export const useAddress = () => {
  const { pathname, search } = useLocation()
  return { ...addressOf(pathname), search }
}

/** `showsPage`: the address is a page no board stands for, so the page itself is shown. `go(id)`: open a board. `named`: the widget the
 *  address the member came by asks for, `{ id, key }`, or null (useNamedPiece.js). */
export default function useBoardAddress(boards, api) {
  const { pathname, search, hash, key } = useLocation()
  const type = useNavigationType()
  const navigate = useNavigate()
  const { section, page } = addressOf(pathname)
  const showsPage = Boolean(page || (section && !boardFor(boards, section, search)))
  // Each arrival is answered once, before anything is painted. A page tidying its own address (a REPLACE on the same
  // path, such as clearing a filter) is not an arrival: it must not pull the member off the tab they chose.
  const seen = useRef({ key, pathname })
  useLayoutEffect(() => {
    const was = seen.current
    if (was.key === key) return
    seen.current = { key, pathname }
    if (type === 'REPLACE' && was.pathname === pathname) return
    if (section) api.openAddress({ section, search })
  }, [key, pathname, search, section, type, api])

  // The open board's own address, whatever opened it (the last board on arriving at /journal, Undo, the boards list).
  useEffect(() => {
    const to = pathOf(currentBoard(api.peek()))
    if (!showsPage && to !== pathname) navigate({ pathname: to, search, hash }, { replace: true, state: { keepFocus: true } })
  }, [boards.boardId, boards.boards, showsPage, pathname, search, hash, navigate, api])

  // Opened by the member: a step of its own in the history, and focus stays on the tab they pressed.
  const go = useCallback((id = currentBoard(api.peek()).id) => {
    api.pickBoard(id)
    const to = pathOf(currentBoard(api.peek()))
    if (to !== pathname) navigate(to, { state: { keepFocus: true } })
  }, [api, navigate, pathname])
  const asked = useArrival()
  const id = asked && section ? boardFor(boards, section, asked.search)?.widget?.id : null
  return { showsPage, section, go, named: id ? { id, key: asked.key } : null }
}
