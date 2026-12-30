// The two widgets that read a Results widget: why the selected stock is there, and every screen by
// group. Both follow the list that leads their colour (screenBus.js).
import { useWorkspace } from '../../charts/WorkspaceContext'
import DetailsCard from '../focus/board/DetailsCard'
import { Dot, Parts } from '../focus/Facts'
import { groupOf, groupSpec } from '../focus/itsGroup'
import { fmtChg } from '../focus/rowNumbers'
import { ScreenSidebar } from '../focus/board/ScreenNav'
import useOnLists, { SEVERAL_LISTS, listsOf } from '../hooks/useOnLists'
import useSavedScreens from '../hooks/useSavedScreens'
import usePinnedScreens from '../focus/usePinnedScreens'
import usePreferences from '../../../hooks/usePreferences'
import focus from '../focus/FocusScreener.module.css'
import { useBus, useScreenerBoard } from './screenBus'
import { fmtDay } from '../../charts/widgets/scanLibrary'
import { lookStyle } from './widgetLook'
import WidgetSettings from './WidgetSettings'
import { SCREENS, WHY } from './widgetTypes'
import { screenItem } from './createPlan'
import { useOwnWhy } from './useOwnRules'
import css from './Widgets.module.css'

const useLead = color => {
  const { bus } = useScreenerBoard()
  return useBus(bus, b => b.get(b.lead(color)))
}

// Its gear, and the colours and text size it wears.
const Dressed = ({ type, title, opts, onOptsChange, children }) => (
  <div className={css.reader} style={lookStyle(opts?.settings)}>
    <WidgetSettings type={type} title={title} opts={opts} onOptsChange={next => onOptsChange?.(next)} />
    {children}
  </div>
)
export const WhyWidget = p => <Dressed type={WHY} title="Why it's here" {...p}><Why color={p.color} /></Dressed>
export const ScreensWidget = p => <Dressed type={SCREENS} title="Screens" {...p}><Screens color={p.color} /></Dressed>

const NONE = []
/** The other ready-made lists the stock is on, by name; pressing one opens it. */
const AlsoOn = ({ label, lists, open }) => (
  <div className={css.alsoOn} role="group" aria-label={label}>
    <Parts parts={lists.map((it, i) => <>{i === 0 && <span className={css.alsoOnHead}>{label} </span>}<button type="button" title={it.description || undefined} onClick={() => open(it)}>{it.name}</button></>)} />
  </div>
)
/** How its group moves today (`day`: the last session's weekday while the numbers are still of that). The group's name opens
 *  its stocks, unless they are the list the stock was picked in. Beside a long name the number has no room: it starts the next
 *  line with the words that go with it. */
const ItsGroup = ({ group: { name, chg, said }, day, open }) => (
  <div className={css.alsoOn} role="group" aria-label="Its group today">
    <span className={css.alsoOnHead}>Its group </span>{open ? <button type="button" title={`Every stock in ${name}, the strongest first`} onClick={open}>{name}</button> : name}
    <span className={css.groupGap}> </span>
    <span className={css.groupMove}><span className={`${css.groupChg} ${chg > 0 ? focus.up : chg < 0 ? focus.down : focus.flat}`}>{fmtChg(chg)}</span><Dot />{said} {day ? `on ${day}` : 'today'}</span>
  </div>
)
function Why({ color }) {
  const v = useLead(color)
  const { groupSyms } = useWorkspace()
  const linked = groupSyms?.[color] || null
  const { bus, addResults, phone } = useScreenerBoard()
  const unopened = useBus(bus, b => b.unopened(color)) != null
  const rules = v?.own || NONE, told = useOwnWhy(rules, v?.day || v?.busy ? null : v?.row?.ticker)
  const answer = useOnLists(!!v?.row && !v.day)
  const lists = listsOf(answer, v?.row?.ticker, v?.starters, v?.screenId)
  const listsLabel = v?.screenId === SEVERAL_LISTS ? `On ${lists.length} list${lists.length === 1 ? '' : 's'}` : 'Also on'
  // One of them opens in the same list and keeps the stock: it is on that one too.
  const openList = item => { v.acts.chooseScreen(item.spec, { ...item, kind: 'starter' }, v.row.ticker); phone?.show(bus.lead(color)) }
  const group = groupOf(v?.row), itsItem = group && screenItem(group.name)
  const openGroup = () => { v.acts.chooseScreen(groupSpec(group.name), itsItem, v.row.ticker); phone?.show(bus.lead(color)) }
  if (!v && unopened) return <div className={css.empty}><p>This says why the stock you pick in a Results widget is there. The one on this color is in a tab that has not been opened yet: open that tab once.</p></div>
  if (!v) {
    return (
      <div className={css.empty}>
        <p>This says why the stock you pick in a Results widget is there. There is no Results widget on this color yet.</p>
        <button type="button" className={focus.btn} onClick={() => addResults(color)}>Add a Results widget</button>
      </div>
    )
  }
  // The reasons are today's; a list on a past day says that day's values in its own columns.
  if (v.day) {
    return (
      <div className={css.empty}>
        <p>{v.screenName} is showing {fmtDay(v.day)}. The reasons here are for today&apos;s list.</p>
        <button type="button" className={focus.btn} onClick={() => v.acts.day(null)}>Back to today</button>
      </div>
    )
  }
  // An empty list has nothing to pick a stock from; what would bring some back stands in the list itself.
  if (!v.row && v.total === 0 && !v.busy) return <div className={css.empty}><p>No stock is on {v.screenName} right now.</p></div>
  // The chart can be on a stock the list does not hold (one typed on the chart). The reasons shown are
  // never another stock's.
  if (linked && v.row && linked !== v.row.ticker && !v.busy) {
    return (
      <div className={css.empty}>
        {/* the list has read its first pages, and may be narrowed: a stock it does not show can still be in the screen */}
        <p><b>{linked}</b> is not {v.hidden ? <>the stock picked in {v.screenName}, which is behind another tab</> : <>among the stocks {v.screenName} is showing</>}.</p>
        <button type="button" className={focus.btn} onClick={() => v.acts.select(v.row.ticker)}>Back to {v.row.ticker}</button>
      </div>
    )
  }
  return (
    <DetailsCard framed={false} row={v.row} livePx={v.livePx} liveChg={v.liveChg} why={v.why} theme={v.theme === group?.name ? null : v.theme} isFlagged={v.isFlagged} structures={v.structures} busy={v.busy} called={v.called}
      also={(group || lists.length > 0) && <>
        {group && <ItsGroup group={group} day={v.groupDay} open={v.screenId === itsItem.id ? null : openGroup} />}
        {lists.length > 0 && <AlsoOn label={listsLabel} lists={lists} open={openList} />}
      </>}
      own={rules.length ? rules.map(r => ({ id: r.handle, name: r.name, parts: told?.[r.handle]?.parts || null })) : null}
      onOpenFilters={v.acts.openFilters} onFlag={v.acts.flag} onWatch={v.acts.watch} />
  )
}

function Screens({ color }) {
  const v = useLead(color)
  const { bus, addResults, phone } = useScreenerBoard()
  const { saved, starters } = useSavedScreens()
  const { prefs } = usePreferences()
  const [pinned] = usePinnedScreens(prefs, starters)
  // With no list on this colour the screen opens in a new one. On a phone the list it opened in comes to the front.
  const open = (spec, item) => {
    if (!v) { addResults(color, { spec, screen: { id: item.id, name: item.name, kind: item.kind, spec } }); return }
    v.acts.chooseScreen(spec, item)
    phone?.show(bus.lead(color))
  }
  return <ScreenSidebar framed={false} starters={starters} saved={saved} pinned={pinned} currentId={v?.screenId} onApply={open} />
}
