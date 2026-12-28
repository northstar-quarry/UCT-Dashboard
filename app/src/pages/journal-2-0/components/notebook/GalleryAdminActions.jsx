// The admin pair of a Template library card: Feature/Unfeature and Hide (P5 fix round 1, ruling P5-T9-R1), as rows of
// the card's "…" menu. ONE copy, read by every card (GalleryCard, StyleLibraryCard, LayoutLibraryCard).
//   * Each action is the review queue's own PATCH (`reviewGalleryTemplate`, which also refreshes the gallery), then the
//     caller's `onChanged` (the gallery's `refresh`).
//   * Hide is a visibility state: the item leaves the library and stays in the Review queue under Hidden, where Unhide
//     brings it back. Nothing here deletes anything.
//   * A member gets no rows; the server refuses one anyway (require_admin).
// Lazy-only: every caller lives in the library's lazy chunk.
import { useState } from 'react'
import { reviewGalleryTemplate } from '../../lib/templateGallery'
import { serverSentence } from './styles/styleErrors'

export function useAdminRows({ item, isAdmin, onChanged, onMessage }) {
  const [working, setWorking] = useState(false)
  if (!isAdmin) return []
  const admin = async (action) => {
    setWorking(true)
    try {
      await reviewGalleryTemplate(item.id, action)
      onMessage?.({ tone: 'ok', text: action === 'hide' ? `Hid “${item.title}”. It is still in the Review queue.`
        : action === 'feature' ? `“${item.title}” is now a UCT pick.` : `“${item.title}” is no longer a UCT pick.` })
      onChanged?.()
    } catch (err) {
      onMessage?.({ tone: 'error', text: serverSentence(err, "Couldn't update that template. Nothing was changed.") })
    } finally {
      setWorking(false)
    }
  }
  return [
    {
      key: 'feature', label: item.featured ? 'Remove from UCT picks' : 'Make it a UCT pick', disabled: working,
      run: () => admin(item.featured ? 'unfeature' : 'feature'),
    },
    { key: 'hide', label: 'Hide from the library', disabled: working, run: () => admin('hide') },
  ]
}
