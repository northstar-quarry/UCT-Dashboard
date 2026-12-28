// P4b Task 7: a shared PAGE LAYOUT's Preview (LayoutLibraryCard.jsx opens it). READ-ONLY: it writes nothing.
//
// It reads the item in full (`getGalleryTemplate`: the LISTED payload, exactly what adopting applies, P4b-T6-R1)
// and the member's own layout, then shows two lists side by side, `Shared` and `Yours now`, of panel labels with
// `Shown` / `Hidden`. `Shared` is the shared lists applied to the member's layout (`applySharedPage`), so a panel
// the shared list leaves out reads Hidden, as adopting would leave it. For Today one choice picks the phase; a phase
// the layout has no list for says so.
// ⛔ A layout whose payload is null cannot be used: the server's sentence, no "Use this layout", and payload.lists
//    is never read (P4b-T6b-R1).
// ⛔ Tab order: the phase, the lists, then the action (the window's foot).
import { useEffect, useState } from 'react'
import ChoiceMenu from '../../../../components/chart/ChoiceMenu'
import usePreferences from '../../../../hooks/usePreferences'
import { getGalleryTemplate } from '../../lib/templateGallery'
import { LAYOUT_UNSUPPORTED_SENTENCE } from '../../lib/styleLibrary'
import { LAYOUT_PREF, PHASES, PHASE_LABELS, applySharedPage, normalizeLayout, resolvePanels } from '../../lib/pageLayouts'
import { refusalSentence } from './StyleLibraryCard'
import LibraryCardFacts from './library/LibraryCardFacts'
import Window from './library/Window'
import styles from './TemplateGallery.module.css'
import p from './library/parts.module.css'

function PanelList({ title, label, panels }) {
  return (
    <div className={styles.layoutCol}>
      <h4 className={p.label}>{title}</h4>
      <ul className={styles.layoutList} aria-label={label}>
        {panels.map((panel) => (
          <li key={panel.id} className={styles.layoutRow} data-shown={panel.shown ? 'true' : 'false'}>
            <span>{panel.label}</span>
            <span className={styles.layoutState}>{panel.shown ? 'Shown' : 'Hidden'}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}

export default function LayoutPreviewSheet({ item, onClose, onUse }) {
  const page = item.layoutPage === 'today' ? 'today' : 'trade'
  const { prefs } = usePreferences()
  const [full, setFull] = useState(null)
  const [error, setError] = useState('')
  const [phase, setPhase] = useState(null)

  useEffect(() => {
    let live = true
    getGalleryTemplate(item.id).then(
      (t) => { if (live) setFull(t || { payload: null }) },
      (err) => { if (live) setError(refusalSentence(err, "Couldn't load this layout.")) },
    )
    return () => { live = false }
  }, [item.id])

  const usable = full && full.payload != null
  const lists = usable && full.payload.lists && typeof full.payload.lists === 'object' ? full.payload.lists : null
  const firstPhase = lists ? (PHASES.find((ph) => ph === 'market' && lists.market) || PHASES.find((ph) => lists[ph]) || 'market') : 'market'
  const shownPhase = page === 'today' ? (phase || firstPhase) : null
  const listName = page === 'trade' ? 'trade' : shownPhase
  const where = page === 'trade' ? 'trade page' : PHASE_LABELS[shownPhase]

  let body
  if (error) body = <p className={p.error} role="alert">{error}</p>
  else if (!full) body = <p className={p.note} role="status">Loading this layout…</p>
  else if (!usable || !lists) body = <p className={p.note} role="status">{LAYOUT_UNSUPPORTED_SENTENCE}</p>
  else {
    const mine = normalizeLayout(prefs?.[LAYOUT_PREF])
    const has = Array.isArray(lists[listName])
    body = (
      <>
        {page === 'today' && (
          <div>
            <ChoiceMenu value={shownPhase} ariaLabel="Phase" onChange={setPhase}
              options={PHASES.map((ph) => ({ value: ph, label: PHASE_LABELS[ph] }))} />
          </div>
        )}
        {has ? (
          <div className={styles.layoutCols}>
            <PanelList title="Shared" label={`Shared, ${where}`}
              panels={resolvePanels(applySharedPage(mine, page, { [listName]: lists[listName] }), page, shownPhase)} />
            <PanelList title="Yours now" label={`Yours now, ${where}`} panels={resolvePanels(mine, page, shownPhase)} />
          </div>
        ) : (
          <p className={p.note}>This layout doesn&apos;t change {PHASE_LABELS[shownPhase] || 'this page'}.</p>
        )}
      </>
    )
  }

  return (
    <Window open onClose={onClose} title={item.title} maxWidth={560}
      footer={usable && lists ? (
        <button type="button" className={`${p.btn} ${p.main}`} onClick={() => onUse?.(full)}>Use this layout</button>
      ) : null}>
      <div className={p.stack}>
        <LibraryCardFacts item={item} />
        {body}
      </div>
    </Window>
  )
}
