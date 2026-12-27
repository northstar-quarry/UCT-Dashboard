// A board drawn small: its own grid, each widget a box with its icon (in the widget's own colour, where it has one). A
// phone's is its strip of widgets. The words beside it say the same, so it is not read out.
import UIcon from '../../../components/ui/UIcon'
import { COLS, ROWS } from './boardModel'
import css from './BoardPicture.module.css'
import { typeMeta, typeName } from './widgetTypes'

const pct = (n, of) => `${(n / of) * 100}%`

export default function BoardPicture({ widgets, phone = false }) {
  return (
    <div className={css.picture} data-phone={phone || undefined} aria-hidden="true">
      {widgets.map((w, i) => (
        <span key={i} style={phone ? undefined : { left: pct(w.x, COLS), top: pct(w.y, ROWS), width: pct(w.w, COLS), height: pct(w.h, ROWS) }}>
          <i style={w.opts?.ownLook && w.opts.settings?.bg ? { background: w.opts.settings.bg } : undefined}><UIcon name={typeMeta(w.type).icon} size={phone ? 12 : 14} gold={false} />{phone && typeName(w.type)}</i>
        </span>
      ))}
    </div>
  )
}
