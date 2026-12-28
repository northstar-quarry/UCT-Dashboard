// What the widgets that draw a list share: which list it is about, what is asked and answered, what a press does, and
// the states in between. Each one adds its own controls and its picture (widgets.jsx).
import { Fragment, useState } from 'react'
import { createPortal } from 'react-dom'
import UIcon from '../../../../components/ui/UIcon'
import { useUctHeaderSlotAlways } from '../../../charts/uctHeaderSlot'
import { fmtDay } from '../../../charts/widgets/scanLibrary'
import DataReceipt from '../../focus/DataReceipt'
import Facts from '../../focus/Facts'
import { FloatMenusContext } from '../../focus/floatMenus'
import focus from '../../focus/FocusScreener.module.css'
import { cleanBag } from '../boardModel'
import { inkStyle, lookStyle } from '../widgetLook'
import { typeName } from '../widgetTypes'
import shared from '../Widgets.module.css'
import WidgetSettings from '../WidgetSettings'
import { lastClose } from './fields'
import PickOne from './PickOne'
import { useAbout } from './useList'
import css from './Analysis.module.css'

const failText = e => (e.status === 400 || e.status === 422 ? 'This cannot be worked out here. Choose another field or another list.'
  : e.status === 402 ? 'This needs a paid plan.' : e.status === 401 || e.status === 403 ? 'Sign in again to see this.' : 'This could not be loaded just now.')

/** The picture of an answer, what is said under it, and what stands there before, instead and without one.
 *  `children(answer, asked)`: `asked` is the question the answer is of, which a choice just made is not yet. `legend`:
 *  the same, drawn under the picture. How fresh the numbers are is said by the list, once; a widget about a screen of its
 *  own has no list to say it. */
export function Picture({ about, got, box, size, notes, legend, always = false, children }) {
  const { answer: a, asked, late, error } = got
  const failed = error && (!a || late)
  const ready = a && !failed && size !== null
  const some = ready && a.n !== 0 // past days have no such number
  const said = some ? [lastClose(a, about.fields, [asked?.field, asked?.tint, ...(asked?.fields || [])])?.text, ...(notes?.(a, asked) || [])].filter(Boolean) : []
  const key = some ? legend?.(a, asked) : null
  return (
    <>
      <div ref={box} className={css.picture} aria-busy={!ready || late} data-late={ready && late ? '' : undefined}>
        {failed ? <Say text={failText(error)} button={error.status === 400 || error.status === 422 ? null : 'Retry'} onClick={about.retry} />
          : !ready ? <Wait />
            : a.n === 0 && !always ? <Say text={`No stock is in ${about.name} right now.`} /> : children(a, asked)}
      </div>
      {ready && ((about.own && a.snapshot_date) || key || said.length > 0) && (
        <div className={css.foot}>
          {key}
          <span title={said.join('. ') || undefined}><Facts text={said.join(' · ')} /></span>
          {about.own && a.snapshot_date && <DataReceipt snapshotDate={a.snapshot_date} live={a.snapshot?.live} premarket={a.snapshot?.premarket} coverage={a.coverage} />}
        </div>
      )}
    </>
  )
}

/** The widget around its picture. `controls(about, set)`: its line of choices; `children(about, set)`: the picture. `past`:
 *  it draws the past itself, so it stays as it is while the list is on another day. */
export default function Frame({ type, id, color, opts = null, onOptsChange, controls = null, past = false, children }) {
  const about = useAbout({ type, id, color, opts })
  const [tries, setTries] = useState(0)
  // Set to something else, it has no part to light up any more.
  const set = patch => { if (about.lit) about.whole(); onOptsChange?.(cleanBag({ ...(opts || {}), ...patch }) || {}) }
  const row = useUctHeaderSlotAlways('screenAnalysis')
  const { screens, own, list, name } = about, day = past ? null : about.day
  const head = (
    <div className={css.head} style={inkStyle(opts?.settings)}>
      <PickOne label={`What this is about: ${name || 'no list yet'}. Change`} title="What this is about" className={css.source} find="Find a screen" value={own ? screens.keyOf(own) : 'list'}
        groups={[{ key: 'list', label: '', items: [{ key: 'list', label: 'The list on this color', hint: list?.screenName }] }, ...screens.groups]}
        onPick={key => set({ of: key === 'list' ? undefined : screens.pick(key) })}>
        <span>{name || 'No list'}</span><UIcon name="chevronDown" size={11} gold={false} />
      </PickOne>
    </div>
  )
  let body
  if (!own && !list && about.unopened) {
    body = <Say text="This draws the list of a Results widget. The one on this color is in a tab that has not been opened yet: open that tab once." />
  } else if (!own && !list) {
    body = <Say text="This draws the list of a Results widget. There is none on this color yet." button="Add a Results widget" onClick={about.addList} />
  } else if (day) {
    body = <Say text={`${name} is showing ${fmtDay(day)}. This draws today's list.`} button="Back to today" onClick={() => list.acts.day(null)} />
  } else if (about.noFields) {
    body = <Say text="The list of fields could not be loaded." button="Retry" onClick={about.retryFields} />
  } else if (!about.spec || !about.fields.ready) {
    body = <Wait />
  } else {
    body = <Fragment key={tries}>{children({ ...about, retry: () => setTries(n => n + 1) }, set)}</Fragment>
  }
  return (
    <FloatMenusContext.Provider value={true}>
      <div className={css.widget} style={lookStyle(opts?.settings)} data-analysis={type}>
        <WidgetSettings type={type} title={typeName(type)} opts={opts} onOptsChange={next => onOptsChange?.(next)} />
        {row ? createPortal(head, row) : head}
        {controls && about.fields.ready && !day && (own || list) && <div className={css.bar}>{controls(about, set)}</div>}
        {body}
      </div>
    </FloatMenusContext.Provider>
  )
}

/** Shown when an answer takes longer than a moment, so a widget never reads as empty or broken. */
const Wait = () => <div className={css.wait} aria-busy="true"><span className="sr-only">Loading</span>{[78, 52, 64, 36].map(w => <i key={w} style={{ width: `${w}%` }} />)}</div>

export const Say = ({ text, button, onClick }) => (
  <div className={shared.empty}>
    <p>{text}</p>
    {button && <button type="button" className={focus.btn} onClick={onClick}>{button}</button>}
  </div>
)
