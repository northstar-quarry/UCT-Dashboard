// A member's first visit to the workspace: what they had on the scan board, as boards here.
//
// Read once, when nothing is stored under the workspace's own key. ⛔ The old keys are only ever
// READ: turning the workspace off gives a member back exactly the board they left.
//   the layout they were on   -> the open board
//   each layout they saved    -> a board of its own, same name
//   the switches (logos, mini charts, ...) -> options of the Results widget they changed
//   the Screener chart's timeframe, tabs and look (`screener_chart_widget`) -> every chart
//   the news widget's filter and look (the same key)                       -> every news widget
import * as old from '../focus/board/boardModel'
import { parseChartWidget, parseScreenerNews } from '../focus/screenerChartPrefs'
import { cleanState, freshState, freeName, MAX_ID } from './boardModel'
import { RESULTS, WHY, SCREENS } from './widgetTypes'

const TYPE = { results: RESULTS, details: WHY, screens: SCREENS, chart: 'chart', news: 'news' }
const has = v => v != null && v !== ''

export function carryOver({ board: rawBoard, chart: rawChart }, { presets, types, tier = null }) {
  // The chart's settings are the member's main chart's, live (useFollowMainChart), so a copy an
  // older visit stored is left behind.
  const { settings: _copied, ...chartOpts } = parseChartWidget(rawChart).opts
  const newsOpts = parseScreenerNews(rawChart).opts
  const optsFor = { chart: chartOpts, news: newsOpts }
  const dress = w => ({ ...w, opts: { ...(optsFor[w.type] || {}), ...(w.opts || {}) } })
  const dressState = state => cleanState({ ...state, boards: state.boards.map(b => ({ ...b, widgets: b.widgets.map(dress) })) }, types)

  if (!has(rawBoard)) return dressState(freshState({ presets, types }))
  const was = old.sanitize(rawBoard, tier)
  const shown = Object.fromEntries(old.SWITCHES.map(([k]) => k).filter(k => was[k]).map(k => [k, true]))
  const widgetsOf = (list, boardId) => list.map((w, i) => ({
    id: `w-${boardId.slice(2, 30)}-${i + 1}`, type: TYPE[w.type], x: w.x, y: w.y, w: w.w, h: w.h, color: 'A',
    opts: w.type === 'results' ? { rows: w.opts?.rows || 'line', ...shown } : {},
  }))
  const state = { boardId: null, boards: [], settings: {} }
  const put = (id, name, preset, changed, widgets) => {
    state.boards.push({ id, name: freeName(state, name), preset, changed, widgets: widgetsOf(widgets, id) })
    return id
  }
  const layout = old.currentLayout(was)
  const onMine = was.mine.some(m => m.id === was.layoutId)
  // Boards that were saved come across as saved. What was on screen is its own board when it is not
  // simply one of those, so an arrangement the member never saved is not lost.
  if (!onMine || was.changed) {
    const preset = !onMine && layout ? layout.id : null
    state.boardId = put('b-carried', layout ? layout.name : 'My board', preset, was.changed || !layout, was.widgets)
  }
  was.mine.forEach((m, i) => {
    const id = put(`b-mine-${i + 1}`.slice(0, MAX_ID), m.name, null, false, m.widgets)
    if (!state.boardId && m.id === was.layoutId) state.boardId = id
  })
  return dressState(state) || dressState(freshState({ presets, types }))
}
