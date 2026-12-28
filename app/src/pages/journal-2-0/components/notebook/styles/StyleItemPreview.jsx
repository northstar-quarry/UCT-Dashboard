// P3b Task 6: a library STYLE's Preview -- the surface P3a uses to show one style in full (ruling P3b-R7) -- with what
// there is to know about it above its composed body and the style's examples ("In use") under it. Its foot is the
// card's own Use and Customize first (library/libraryUse.js, the one door), and is not there on the member's own item.
// ⛔ Why not TemplatePreview itself: that one is the New note window's too, and P3b adds nothing there
//    (ruling P3b-R9). This file is only ever imported by TemplateGallery.jsx, a lazy chunk, so it ships inside it.
import { useRef, useState } from 'react'
import { doorLostSentence, widgetsWaveOn } from '../../../lib/notebookWidgetsFlags'
import { DocBody } from '../TemplatePreview'
import LibraryCardFacts from '../library/LibraryCardFacts'
import Window from '../library/Window'
import ExamplesInUse from './ExamplesInUse'
import p from '../library/parts.module.css'

export default function StyleItemPreview({ open, onClose, item, body, examples, examplesReportable = false,
  loading = false, loadError = null, busy = false, landNote = null, onMessage }) {
  const [using, setUsing] = useState(false)
  const usingRef = useRef(false)
  const canUse = Boolean(item) && !item.mine && widgetsWaveOn(11)
  // ⛔ The note lands only AFTER this sheet has closed: the page under a Sheet is inert, and focus cannot go into it.
  const land = typeof landNote === 'function' ? { landNote: (...note) => { onClose?.(); setTimeout(() => landNote(...note), 0) } } : {}
  const run = async (name) => {
    if (usingRef.current || busy) return
    usingRef.current = true
    setUsing(true)
    let said
    try {
      said = await (await import('../library/libraryUse'))[name](item, land)
    } catch {
      said = doorLostSentence()
    }
    usingRef.current = false
    setUsing(false)
    onClose?.()
    if (said) onMessage?.({ tone: 'error', text: said })
  }
  const said = [body?.content?.length > 0 && 'Shown with your own data.',
    item?.mine && 'Your own property defaults are not shared.'].filter(Boolean).join(' ')
  return (
    <Window open={open} onClose={onClose} title={item?.title || 'Preview'} maxWidth={640}
      footer={canUse ? (
        <>
          <button type="button" className={p.btn} disabled={busy || using} onClick={() => run('openCustomize')}>Customize first</button>
          <button type="button" className={`${p.btn} ${p.main}`} disabled={busy || using || loading}
            onClick={() => run('useLibraryTemplate')}>Use</button>
        </>
      ) : null}>
      <div className={p.stack}>
        {item && <LibraryCardFacts item={item} />}
        {loading ? (
          <p className={p.note} role="status">Loading preview…</p>
        ) : loadError ? (
          <p className={p.error} role="alert">{loadError}</p>
        ) : (
          <>
            {said && <p className={p.note}>{said}</p>}
            <DocBody body={body} />
            <ExamplesInUse examples={examples} reportable={examplesReportable} />
          </>
        )}
      </div>
    </Window>
  )
}
