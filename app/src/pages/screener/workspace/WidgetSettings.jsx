// The gear of the Screener's own widgets, and what it opens: the widget's page in the Charts settings
// window (charts/density/). The panel is the one the Charts widgets use, with a Results widget's rows added.
import { Suspense, useMemo } from 'react'
import lazy from '../../../utils/lazyWithRetry'
import UIcon from '../../../components/ui/UIcon'
import UctCtrlPortal from '../../charts/UctCtrlPortal'
import { useDockedSettingsState } from '../../charts/density/widgetDock'
import { headerScaleFor, useUctHeaderScale } from '../../charts/uctHeaderSlot'
import gear from '../../charts/widgets/NewHighsLowsWidget.module.css'
import { mergeNhnlSettings } from '../../charts/widgets/nhnlSettings'
import { SWITCHES } from '../focus/board/boardModel'
import { LIST_STYLES, TEXT_SIZES, shownByDefault, showsIn } from './widgetLook'
import { COMPARE, CONTRACT, CONTRACTS, DAYS, GROUPS, HEAT, INTEREST, IV_RANK, NUMBERS, PLOT, SPREAD, VOLUME } from './widgetTypes'

const NewsSettingsPanel = lazy(() => import('../../charts/widgets/NewsSettingsPanel'))
const ON_OFF = [{ key: 'on', label: 'On' }, { key: 'off', label: 'Off' }]
const SIZE = { label: 'Text size', rows: [{ key: 'fontSize', label: 'Size', type: 'segmented', options: TEXT_SIZES.map(([key, label]) => ({ key, label })) }] }
const ROWS = { label: 'Rows', rows: [
  { key: 'rows', label: 'Row style', type: 'segmented', options: LIST_STYLES.map(([key, label]) => ({ key, label })) },
  ...SWITCHES.map(([key, label]) => ({ key, label, type: 'segmented', options: ON_OFF })),
] }
const STYLE = { ...ROWS, rows: ROWS.rows.slice(0, 1) } // charts have no rows for the switches to change
const SWITCH_KEYS = SWITCHES.map(([key]) => key)
// What the pictures of a list say with their text color, and with up and down: the ones in NO_SIGNS have nothing green or red in them.
const PICTURES = [NUMBERS, GROUPS, SPREAD, PLOT, HEAT, DAYS, COMPARE, CONTRACTS, VOLUME, IV_RANK, INTEREST, CONTRACT], NO_SIGNS = [SPREAD, PLOT, DAYS, COMPARE, CONTRACTS, VOLUME, IV_RANK]

export default function WidgetSettings({ type, title, opts, onOptsChange, list = false }) {
  const [open, setOpen] = useDockedSettingsState()
  const own = opts?.settings || null
  useUctHeaderScale(headerScaleFor(own?.fontSize || 11, 11))
  const shown = useMemo(() => {
    const s = mergeNhnlSettings(own)
    const colors = { ...s, textColor: s.textColor || '#ededed', upColor: s.upColor || '#34d17c', downColor: s.downColor || '#f24b42' }
    return list ? { ...colors, rows: opts?.rows || 'line', ...Object.fromEntries(SWITCH_KEYS.map(k => [k, showsIn(k, opts) ? 'on' : 'off'])) } : colors
  }, [own, opts, list])
  // Only what the member changed is kept, so the rest goes on following the page.
  const change = patch => {
    const bag = {}, look = {}
    for (const [k, v] of Object.entries(patch)) {
      if (list && k === 'rows') bag.rows = v
      else if (list && SWITCH_KEYS.includes(k)) bag[k] = (v === 'on') === shownByDefault(k, { ...opts, ...bag }) ? undefined : v === 'on'
      else if (JSON.stringify(v) !== JSON.stringify(shown[k])) look[k] = v
    }
    onOptsChange({ ...(opts || {}), ...bag, ...(Object.keys(look).length ? { settings: { ...(own || {}), ...look } } : {}) })
  }
  return (
    <>
      <UctCtrlPortal>
        <button type="button" className={`${gear.gear} ${open ? gear.gearOn : ''}`} data-guide="widget.settings" onClick={() => setOpen(true)} title={`${title} settings`} aria-label={`${title} settings`}>
          <UIcon name="gear" size={13} gold={false} />
        </button>
      </UctCtrlPortal>
      {open && (
        <Suspense fallback={null}>
          <NewsSettingsPanel title={`${title} settings`} widgetType={type} settings={shown} onChange={change} onReset={() => onOptsChange({ ...(opts || {}), settings: undefined })}
            onClose={() => setOpen(false)} textHint={PICTURES.includes(type) ? 'words, numbers and bars' : 'symbols and names'} perfLabel={PICTURES.includes(type) ? 'numbers above and below zero' : 'change on the day'} showPerf={!NO_SIGNS.includes(type)} extraSections={list ? [SIZE, shown.rows === 'charts' ? STYLE : ROWS] : [SIZE]} />
        </Suspense>
      )}
    </>
  )
}
