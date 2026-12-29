// An options widget around its table or card: its choices in the title row and the line under it, and the states in
// between. The look is the one the widgets that draw a list have (analysis/Analysis.module.css).
import { createPortal } from 'react-dom'
import Input from '../../../../components/ui/Input'
import UIcon from '../../../../components/ui/UIcon'
import { useUctHeaderSlotAlways } from '../../../charts/uctHeaderSlot'
import Facts from '../../focus/Facts'
import { FloatMenusContext } from '../../focus/floatMenus'
import css from '../analysis/Analysis.module.css'
import { Say } from '../analysis/Frame'
import PickOne from '../analysis/PickOne'
import { cleanBag } from '../boardModel'
import { inkStyle, lookStyle } from '../widgetLook'
import { typeName } from '../widgetTypes'
import WidgetSettings from '../WidgetSettings'
import { EVERY, LIST, MOST_STOCKS, NAMED, STOCK, scopesOf, stocksIn } from './asks'
import own from './Options.module.css'
import useTyped from './useTyped'

const SCOPE = { [EVERY]: ['Every stock', null], [STOCK]: ['The stock on this color', 'Follows what you select'], [LIST]: ['The list on this color', `Its first ${MOST_STOCKS} stocks`], [NAMED]: ['Stocks you name', `Up to ${MOST_STOCKS}`] }
const failText = e => (e.status === 404 ? 'The options log is switched off right now.' : e.status === 400 || e.status === 422 ? 'One of these filters could not be read.'
  : e.status === 401 || e.status === 403 ? 'Sign in again to see this.' : 'This could not be loaded just now. That does not mean there is nothing to show.')
const WHY = {
  stock: 'Select a stock on this color and its options show here.',
  list: 'This follows a Results list on this color, and there is none yet. Add one, or choose every stock.',
  empty: 'No stock is in the list on this color right now.',
  none: 'Type the symbols you want above, with a space between them.',
  failed: 'The stocks in the list on this color could not be read.',
}
// What the server says when it has no answer yet, in a member's words.
const STATUS = {
  computing: 'Comparing the two newest closes. The first look at a new day takes a minute or two, and this fills in on its own.',
  one_session: 'Only one close is recorded so far. A change needs two.', no_sessions: 'No close has been recorded yet.', no_screen: 'No close has been recorded yet.',
}

// The stocks a widget is only about, typed. They are asked for when it is done: on Enter, or on leaving it.
function Stocks({ value, onSet }) {
  const kept = stocksIn(value).join(' ')
  const typed = useTyped(kept, t => { const next = stocksIn(t); if (next.join(' ') !== kept) onSet(next) })
  return <label className={own.choice}><span>Only</span><Input className={own.stocks} aria-label="Only these stocks" placeholder="NVDA AMD" spellCheck={false} autoCapitalize="characters" {...typed} /></label>
}

const Wait = () => <div className={css.wait} aria-busy="true"><span className="sr-only">Loading</span>{[78, 52, 64, 36].map(w => <i key={w} style={{ width: `${w}%` }} />)}</div>

/** `choices`: more to choose in the title row. `scope`: useScope's answer, or null for a widget that is always about the
 *  stock on its color. `got`: useOptionAnswer's. `foot(data)`: [what is said under it, the whole of it for a pointer]. */
export default function OptionFrame({ type, opts = null, onOptsChange, choices = null, controls = null, scope = null, got, foot = null, said = null, none = null, children }) {
  const set = patch => onOptsChange?.(cleanBag({ ...(opts || {}), ...patch }) || {})
  const row = useUctHeaderSlotAlways('screenAnalysis')
  const scopes = scopesOf(type), { data, late, error } = got
  // The title row says the widget's name itself where it is wide enough (.uctTitle on the Charts page's widgets).
  const head = (choices || scopes.length > 1) && (
    <div className={`${css.head} ${own.head}`} style={inkStyle(opts?.settings)}>
      {choices ? choices(set) : <span className={own.title}>{typeName(type)}</span>}
      {scopes.length > 1 && (
        <PickOne label={`Stocks: ${scope.of === STOCK && scope.stock ? scope.stock : SCOPE[scope.of][0]}. Change`} title="Which stocks" className={css.source} value={scope.of} find="Which stocks"
          groups={[{ key: 'of', label: '', items: scopes.map(key => ({ key, label: SCOPE[key][0], hint: SCOPE[key][1] })) }]} onPick={key => set({ of: key === EVERY ? undefined : key, stocks: key === NAMED ? opts?.stocks || stocksIn(scope.stock || '') : undefined })}>
          <span>{scope.of === STOCK ? scope.stock || 'No stock yet' : scope.of === LIST ? scope.name || 'No list yet' : scope.of === NAMED ? scope.name || 'No stock yet' : 'Every stock'}</span><UIcon name="chevronDown" size={11} gold={false} />
        </PickOne>
      )}
    </div>
  )
  const why = scope?.why && scope.why !== 'wait' ? scope.why : null
  const status = data && data.status && data.status !== 'ok' ? data.status : null
  const failed = error && (!data || late)
  let body, ready = false
  if (why) body = <Say text={WHY[why]} button={why === 'failed' ? 'Retry' : why === 'list' || why === 'empty' || why === 'none' ? 'Every stock' : null} onClick={why === 'failed' ? scope.again : () => set({ of: undefined, stocks: undefined })} />
  else if (failed) body = <Say text={failText(error)} button={[400, 404, 422].includes(error.status) ? null : 'Retry'} onClick={got.retry} />
  else if (!data) body = <Wait />
  else if (data.paywalled) body = <Say text="Option data needs a paid plan." />
  else if (status) body = <Say text={STATUS[status] || data.note || 'This could not be worked out just now.'} button={status === 'computing' || STATUS[status] ? null : 'Retry'} onClick={got.retry} />
  else { ready = true; body = none?.(data, set) || children(data, set) }
  const [line, whole] = ready && foot ? foot(data) : []
  return (
    <FloatMenusContext.Provider value={true}>
      <div className={`${css.widget} ${own.widget}`} style={lookStyle(opts?.settings)} data-options={type}>
        <WidgetSettings type={type} title={typeName(type)} opts={opts} onOptsChange={next => onOptsChange?.(next)} />
        {row ? createPortal(head, row) : head}
        {(controls || scope?.of === NAMED) && <div className={css.bar}>{scope?.of === NAMED && <Stocks value={opts?.stocks} onSet={stocks => set({ stocks })} />}{controls?.(set)}</div>}
        <div className={css.picture} aria-busy={!ready || late} data-late={ready && late ? '' : undefined}>{body}</div>
        {(line || said) && <div className={`${css.foot} ${own.foot}`}><span title={whole || undefined} role={said ? 'status' : undefined}>{said || <Facts wrap text={line} />}</span></div>}
      </div>
    </FloatMenusContext.Provider>
  )
}
