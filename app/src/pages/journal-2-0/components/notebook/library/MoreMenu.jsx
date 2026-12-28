// The "…" of one row, one card or one window: everything else that can be done with it, named for what it belongs to
// ("Options for <name>"). It runs the Notebook's one menu engine (NewNoteMenu.jsx), so its keys are every menu's keys.
// `items` are MenuRows' items; a falsy one is left out, and with none left nothing is drawn. `btnRef` is the button,
// for a caller that has to put focus back on it.
import UIcon from '../../../../../components/ui/UIcon'
import { TOOLBAR_ICON } from '../../../lib/notebookIcons'
import { MenuRows, useMenuButton } from '../NewNoteMenu'
import p from './parts.module.css'

export default function MoreMenu({ name, label = `Options for ${name}`, items, disabled = false, btnRef = null, className = '' }) {
  const menu = useMenuButton()
  const rows = items.filter(Boolean)
  if (!rows.length) return null
  const { ref, ...trigger } = menu.triggerProps
  return (
    <span className={`${p.menuBox} ${className}`}>
      <button type="button" {...trigger} ref={(el) => { ref.current = el; if (btnRef) btnRef.current = el }}
        className={`${p.btn} ${p.icon}`} disabled={disabled} aria-label={label} title={label} data-options="">
        <UIcon name="more" {...TOOLBAR_ICON} />
      </button>
      {menu.open && <div {...menu.menuProps} aria-label={label}><MenuRows menu={menu} items={rows} label={name} /></div>}
    </span>
  )
}
