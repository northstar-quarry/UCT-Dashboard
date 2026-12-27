// What the widgets of one board share: what their lists say (screenBus.js), the questions that go out together, the
// stock each list stands on, and the screens a link brings. A computer's page and a phone's are both made of it.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import useDoorParam from '../../../hooks/useDoorParam'
import { resolveActiveTab } from '../../charts/widgetTabs'
import { SAVED_SCREEN_PARAM } from '../shell/specUrl'
import { createAsker } from './analysis/askAbout'
import { fieldsWanted } from './analysis/asks'
import { savedScreen } from './arrival'
import { inOrder } from './boardModel'
import { createScanBatcher } from './scanBatch'
import { createScreenBus, useBus } from './screenBus'
import { OPTIONS } from './sides'
import useActs from './useActs'
import useVisit from './useVisit'
import { RESULTS } from './widgetTypes'

// What is said when a change could not be kept (useScreenerWorkspace.js `save`).
export const UNSAVED = {
  'too-big': 'These boards are too big to save. Remove a widget or a board.',
  unread: 'Your boards could not be read, so changes here are not saved.',
}

// Every list on a board in reading order (a tab counts where its widget sits), the colours that have a chart in front
// (what decides who leads, and whose next stocks are fetched ahead), and every widget there is.
export function arrangementOf(widgets) {
  const lists = [], charts = [], all = [], colors = {}
  for (const w of inOrder(widgets)) {
    if (w.type === RESULTS) { lists.push(w.id); colors[w.id] = w.color }
    all.push(w.id, ...(w.wtabs || []).map(t => `${w.id}:${t.id}`))
    for (const t of w.wtabs || []) if (t.type === RESULTS) { lists.push(`${w.id}:${t.id}`); colors[`${w.id}:${t.id}`] = t.color }
    const front = resolveActiveTab(w)
    if (front.type === 'chart') charts.push(front.color)
  }
  return { lists, charts, all, colors }
}

/** `say(text)`: a line for the member; it must keep its identity. `addList(color, opts, part)`: another list, showing only
 *  that part of itself. `chartColors`: the colours whose stock is on a chart, when the board itself has none. `onScreen()`:
 *  a link opened a screen in the list in use. `toStocks()`: brings the Stocks boards in front, where a screen is opened.
 *  Answers { bus, places, plan, visit, ofBoard (for ScreenerBoardContext), newResults(color, opts), expect(type, part), beforeTake(change) }. */
export default function useSharedBoard({ workspace, say, addList, chartColors = null, onScreen = null, toStocks = null }) {
  const { board, waiting } = workspace, away = workspace.side === OPTIONS && !!toStocks
  const [bus] = useState(createScreenBus)
  const [ask] = useState(() => createScanBatcher())
  const [askAbout] = useState(() => createAsker())
  const [places] = useState(() => new Map()) // list -> the stock it stands on, for when it is drawn again
  const wants = JSON.stringify(fieldsWanted(board.widgets)) // as text, so a widget moved is not a change
  const wanted = useMemo(() => JSON.parse(wants), [wants])
  const plan = useMemo(() => arrangementOf(board.widgets), [board.widgets])
  useEffect(() => { bus.arrange(plan.lists, chartColors || plan.charts, plan.all, plan.colors) }, [bus, plan, chartColors])
  const visit = useVisit({ mainList: plan.lists[0] || null, say })
  const newResults = useCallback((color, opts = null) => ({ color: /^[A-H]$/.test(color) ? color : 'A', opts: { rows: 'line', nth: plan.lists.length, ...(opts || {}) } }), [plan])

  // A list just added is the list in use: its first stock goes on the chart, and the next sentence is about it.
  // `part`: the only part of it to show (screenBus.js).
  const awaited = useRef(null)
  const expect = useCallback((type, part = null) => { awaited.current = type === RESULTS ? { had: new Set(board.widgets.map(w => w.id)), part } : null }, [board.widgets])
  useEffect(() => {
    const now = awaited.current, made = now && board.widgets.find(w => w.type === RESULTS && !now.had.has(w.id))
    if (!made) return
    awaited.current = null
    bus.use(made.id)
    if (now.part) bus.show(made.id, now.part.by, now.part)
  }, [bus, board.widgets])

  const { visitFor, onKept } = visit
  const doors = useActs({ onKept, addResults: addList, toStocks: () => toStocks?.() })
  // A screen from a link opens in the board's first list, so a board without one gets one, once for each link.
  // On the options side it is the Stocks boards it belongs to, and they come in front first.
  const given = useRef(null), { came } = visit, listless = !waiting && !plan.lists.length
  useEffect(() => {
    if (!listless || !came || given.current === came) return
    if (away) { doors.toStocks(); return }
    given.current = came
    doors.addResults('A')
  }, [listless, came, away, doors])
  // Before boards change all at once (UCT Agent's doing, or its undo): a list put on this board is the one in use, and one that
  // went into or out of tabs keeps its stock.
  const beforeTake = ({ open, set, moved }) => {
    for (const [to, from] of Object.entries(moved)) places.set(to, places.get(from))
    if (open !== board.id) visit.leave()
    else if (set[open]?.widgets.some(w => w.type === RESULTS && !moved[w.id] && !board.widgets.some(x => x.id === w.id))) expect(RESULTS)
  }
  const ofBoard = useMemo(() => ({ bus, ask, askAbout, wanted, places, visitFor, ...doors }), [bus, ask, askAbout, wanted, places, visitFor, doors])

  const [held, setHeld] = useState(null) // a screen to open once the Stocks boards are in front
  const openScreen = (spec, item) => {
    if (away && !plan.lists.length) { setHeld({ spec, item }); toStocks(); return }
    const list = bus.get(bus.main())
    if (list) { list.acts.chooseScreen(spec, item); onScreen?.() } else addList('A', { spec, screen: { ...item, spec } })
  }
  useDoorParam(SAVED_SCREEN_PARAM, id => {
    savedScreen(id).then(rec => openScreen(rec.spec, { id: rec.id, name: rec.name, kind: 'saved', spec: rec.spec }))
      .catch(err => { console.warn('[screener] savedScreen door:', err?.message || err); say('That saved screen could not be opened. It may have been deleted.') })
  }, { ready: !waiting })
  const openHeld = useActs({ now: h => openScreen(h.spec, h.item) }), main = useBus(bus, b => b.main())
  useEffect(() => {
    if (!held || away || (plan.lists.length && !main)) return
    openHeld.now(held)
    setHeld(null) // eslint-disable-line react-hooks/set-state-in-effect -- it is opened once
  }, [held, away, main, plan.lists.length, openHeld])
  return { bus, places, plan, visit, ofBoard, newResults, expect, beforeTake }
}
