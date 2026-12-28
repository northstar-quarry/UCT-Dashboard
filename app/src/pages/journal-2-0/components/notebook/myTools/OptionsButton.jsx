import UIcon from '../../../../../components/ui/UIcon'
import p from '../library/parts.module.css'

/** The "…" of one row in My tools and in the template manager's lists. The menu it opens is the list's own
 *  (ContextPopover: a sheet of rows on touch), so the button only says which thing it is for. */
export default function OptionsButton({ d, touch, open, busy, onMenu }) {
  return (
    <button type="button" className={`${p.btn} ${p.icon}`} aria-label={`Options for ${d.name}`} title={`Options for ${d.name}`}
      aria-haspopup={touch ? 'dialog' : 'menu'} aria-expanded={open} aria-busy={busy || undefined}
      data-actions-for={d.id} onClick={(e) => onMenu(d, e.currentTarget)}>
      <UIcon name="more" size={16} gold={false} />
    </button>
  )
}
