// One widget of a phone's board, the full width: its title row (what it is about, its settings, what can be done with
// it), then the widget itself, exactly as a computer's board draws it.
import { Suspense, memo, useMemo, useState } from 'react'
import ErrorBoundary from '../../../../components/ErrorBoundary'
import { SkeletonTable } from '../../../../components/Skeleton'
import UIcon from '../../../../components/ui/UIcon'
import { WidgetIdContext } from '../../../charts/density/widgetDock'
import { UctHeaderSlotContext } from '../../../charts/uctHeaderSlot'
import { SCREENER_HOST } from '../screenerWidgets'
import { lookStyle } from '../widgetLook'
import { RESULTS, typeName } from '../widgetTypes'
import css from './Phone.module.css'

/** `shown` false: it stays as it is behind the one on show (the list in use). */
function PhoneWidget({ widget, shown, onOpts, onMore }) {
  const [row, setRow] = useState(null), [controls, setControls] = useState(null), [more, setMore] = useState(null)
  const [tries, setTries] = useState(0)
  const slots = useMemo(() => ({ row, rowAlways: row, controls, more, claim: null }), [row, controls, more])
  const { id, type, opts, color } = widget
  const { component: Widget, props } = SCREENER_HOST.types[type]
  return (
    <section className={css.widget} style={lookStyle(opts?.settings)} aria-label={typeName(type)} data-widget={id} data-shown={shown || undefined} inert={!shown}>
      <div className={css.head}>
        <div ref={setRow} className={css.title} />
        <div ref={setControls} className={css.gear} />
        {/* A list has a menu of its own, with this in it: one ⋯ for each widget. */}
        {type === RESULTS ? <div ref={setMore} className={css.gear} />
          : <button type="button" className={css.icon} aria-label={`More for ${typeName(type)}`} aria-haspopup="dialog" onClick={() => onMore(id)}><UIcon name="more" size={18} gold={false} /></button>}
      </div>
      <UctHeaderSlotContext.Provider value={slots}>
        <WidgetIdContext.Provider value={id}>
          <div className={css.body}>
            {/* Its own wait and its own fault: a widget whose code is still coming must never take the page away around it
                (with it would go the two slots above, and the widget would start over, for good). */}
            <ErrorBoundary key={tries} fallback={<Broken onRetry={() => setTries(n => n + 1)} onMore={() => onMore(id)} />}>
              <Suspense fallback={<div className={css.waiting}><SkeletonTable rows={8} cols={3} /></div>}>
                {row && controls && (more || type !== RESULTS) && <Widget {...props({ colorKey: color, opts, onOptsChange: next => onOpts(id, next), groupId: id })} />}
              </Suspense>
            </ErrorBoundary>
          </div>
        </WidgetIdContext.Provider>
      </UctHeaderSlotContext.Provider>
    </section>
  )
}
const Broken = ({ onRetry, onMore }) => (
  <div className={css.waiting} role="alert">
    <p>This widget could not be drawn.</p>
    <div className={css.ways}><button type="button" className={css.soft} onClick={onRetry}>Try again</button><button type="button" className={css.soft} onClick={onMore}>Move or remove it</button></div>
  </div>
)

export default memo(PhoneWidget)
