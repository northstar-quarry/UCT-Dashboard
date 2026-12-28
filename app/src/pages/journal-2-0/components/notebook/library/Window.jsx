// The frame every Notebook window opens in: components/mobile/Sheet (a window on a desktop, a sheet from below on
// touch) with the Journal's one window look (../../windowLook.js). One title, one ×; a `footer` only where there is
// something to press. `steady`: the window keeps its height while what is in it changes (a search, a tab).
// The look is provided here as well as by JournalLayout: a window opened from a placed block has a root of its own.
// `data-menus="theme"`: a list opened from in here wears the member's theme (components/chart/menusOf.js).
import Sheet from '../../../../../components/mobile/Sheet'
import { SheetSkin } from '../../../../../components/mobile/sheetSkin'
import { JOURNAL_WINDOW } from '../../windowLook'
import p from './parts.module.css'

export default function Window({ steady = false, className = '', footer = null, children, ...sheet }) {
  return (
    <SheetSkin.Provider value={JOURNAL_WINDOW}>
      <Sheet labelledByTitle variant="auto" {...sheet} className={`${p.window} ${steady ? p.steady : ''} ${className}`}
        footer={footer ? <div className={p.foot} data-menus="theme">{footer}</div> : null}>
        <div className={p.windowBody} data-menus="theme">{children}</div>
      </Sheet>
    </SheetSkin.Provider>
  )
}
