// The Template library's window: one title, one ×, and TemplateGallery inside it. Every door to the library opens this
// (the New note window, Manage templates), so it is one room wherever it is reached from. `initialType` is the kind of
// thing it opens on; the rest goes to the gallery as it is.
// The gallery is a lazy chunk of its own: the window stands at once and says it is loading.
import { Suspense } from 'react'
import lazyChunk from '../../../lib/lazyChunk'
import Window from './Window'
import p from './parts.module.css'

const TemplateGallery = lazyChunk(() => import('../TemplateGallery'))

export default function LibrarySheet({ onClose, ...gallery }) {
  return (
    <Window open onClose={onClose} title="Template library" maxWidth={960} steady>
      <Suspense fallback={<p className={p.note} role="status">Loading the Template library…</p>}>
        <TemplateGallery {...gallery} />
      </Suspense>
    </Window>
  )
}
