// The address and the open board, kept in step (sections.js holds the rules). An address the member arrives at opens
// its board; opening a board puts its address in the bar, so Back, a reload and a shared link all land where they were.
import { useCallback, useEffect, useLayoutEffect, useRef } from 'react'
import { useLocation, useNavigate, useNavigationType } from 'react-router-dom'
import { currentBoard } from './boardModel'
import { addressOf, boardFor, pathOf } from './sections'
import { useArrival } from './useNamedPiece'
import { carriesFilter, namesTags, withoutFilter } from '../lib/filterAddress'

export const useAddress = () => {
  const { pathname, search } = useLocation()
  return { ...addressOf(pathname), search }
}

/** `showsPage`: the address is a page no board stands for, so the page itself is shown. `go(id)`: open a board. `named`: the widget the
 *  address the member came by asks for, `{ id, key }`, or null (useNamedPiece.js). `feelings`: the account's list of them, null until known. */
export default function useBoardAddress(boards, api, feelings = null) {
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
    if (!page) api.openAddress({ section, search, feelings })
  }, [key, pathname, search, section, page, feelings, type, api])

  // The open board's own address, whatever opened it (the last board on arriving at /journal, Undo). Not while one asked for by `go` is on its
  // way: until 2026-12-31 that was replaced at once by its path with what the OLD address asked for behind it, and the calendar opened from the
  // Notebook at `?view=all` drew nothing.
  const pressedAt = useRef(null)
  useEffect(() => {
    if (pressedAt.current === key) return
    pressedAt.current = null
    const to = pathOf(currentBoard(api.peek()))
    if (!showsPage && to !== pathname) navigate({ pathname: to, search, hash }, { replace: true, state: { keepFocus: true } })
  }, [boards.boardId, boards.boards, showsPage, key, pathname, search, hash, navigate, api])

  // A filter in the address is the board's by now (useJournalBoards.js) and leaves the address: left there, a reload or Back would put it over
  // what the member chose since. It waits for the member's own boards, and when it names tags for the account to say which are feelings.
  // The address changes a frame later: where the keyboard goes on arriving is decided in this one (lib/routeFocus.jsx).
  const takes = boards.read === true && carriesFilter(search) && (Boolean(feelings) || !namesTags(search))
  useEffect(() => {
    if (showsPage || !takes) return undefined
    api.takeFilter({ search, feelings })
    const frame = requestAnimationFrame(() => navigate({ pathname, search: withoutFilter(search), hash }, { replace: true, state: { keepFocus: true } }))
    return () => cancelAnimationFrame(frame)
  }, [showsPage, takes, feelings, pathname, search, hash, navigate, api])

  // Opened by the member: a step of its own in the history, and focus stays on the tab they pressed.
  const go = useCallback((id = currentBoard(api.peek()).id) => {
    api.pickBoard(id)
    const to = pathOf(currentBoard(api.peek()))
    if (to === pathname) return
    pressedAt.current = key
    navigate(to, { state: { keepFocus: true } })
  }, [api, navigate, key, pathname])
  const asked = useArrival()
  const id = asked && section ? boardFor(boards, section, asked.search)?.widget?.id : null
  return { showsPage, section, go, named: id ? { id, key: asked.key } : null }
}
