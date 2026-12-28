// One card of the Template library, the same for everything that can be shared: what kind of thing it is (its picture),
// its name, one line about it, and two buttons, Preview and Use. Everything else it offers is in its "…"; who made it
// and how often it is used is in its preview (LibraryCardFacts.jsx).
// `menu`: MenuRows items. `status`: a sentence of its own under the buttons. A missing `onPreview` / `onUse` draws no
// button. ⛔ Lazy-only: part of the Template library's chunk.
import { useId } from 'react'
import UIcon from '../../../../../components/ui/UIcon'
import { TOOLBAR_ICON } from '../../../lib/notebookIcons'
import MoreMenu from './MoreMenu'
import p from './parts.module.css'

const TYPE_ICONS = Object.freeze({
  page_layout: 'dashboard', widget_definition: 'chart', routine: 'clock', tracker: 'check',
})

export default function ItemCard({ item, line, onPreview = null, onUse = null, useLabel = 'Use', busy = false, using = false,
  menu = [], menuRef = null, status = null, ...marks }) {
  const uid = useId()
  return (
    <li className={p.card} data-gallery-card="" data-gallery-id={item.id} {...marks}>
      <div className={p.cardHead}>
        <UIcon name={TYPE_ICONS[item.itemType] || 'document'} {...TOOLBAR_ICON} className={p.rowIcon} />
        <h4 className={p.cardTitle} id={`${uid}-title`}>{item.title}</h4>
        <MoreMenu name={item.title} items={menu} btnRef={menuRef} />
      </div>
      <p className={p.cardLine}>{line}</p>
      <div className={p.actions} role="group" aria-labelledby={`${uid}-title`}>
        {onPreview && (
          <button type="button" className={p.btn} onClick={onPreview} disabled={busy} aria-label={`Preview ${item.title}`}>
            Preview
          </button>
        )}
        {onUse && (
          <button type="button" className={`${p.btn} ${p.main}`} onClick={onUse} disabled={busy || using}
            aria-label={`${useLabel} ${item.title}`} data-tour="library-adopt" data-library-use="">
            {useLabel}
          </button>
        )}
      </div>
      {status}
    </li>
  )
}
