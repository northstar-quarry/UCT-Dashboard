// P3a Task 9: one author's page inside the community library (TemplateGallery.jsx opens it from "More from <author>"
// in a card's options). Lazy-only, like the gallery that renders it.
//
// It shows the author's display label, how many items they have published, a Follow / Following
// toggle (aria-pressed; not offered on your own page, which the server refuses too), and their listed
// items, each through LibraryCard (P4b Task 7: the ONE card dispatcher, with the gallery's own `cardProps`).
// The way back is the gallery's own ("All templates" in its top row); its filters live there and were never reset.
// ⛔ The author is the opaque handle (R-P3-2). The page carries a label, never an id or an email.
import { useEffect, useId, useRef, useState } from 'react'
import { followAuthor, useAuthorPage } from '../../lib/styleLibrary'
import { refusalSentence } from './StyleLibraryCard'
import LibraryCard from './LibraryCard'
import LoadFailed from '../LoadFailed'
import styles from './TemplateGallery.module.css'
import p from './library/parts.module.css'

export default function AuthorView({ handle, onMessage, cardProps = {} }) {
  const uid = useId()
  const headingRef = useRef(null)
  const { author, items, error, isLoading, refresh } = useAuthorPage(handle)
  const [following, setFollowing] = useState(null)        // null: what the page said
  const [working, setWorking] = useState(false)
  const isFollowing = following ?? Boolean(author?.following)

  // The heading takes focus ONCE per author (on open, or when the handle changes), never on a
  // revalidation: Follow / Unfollow refetch this page and hand back a new `author` object, and keying
  // on it moved focus off the toggle the member just pressed (review I-1).
  const focusedFor = useRef(null)
  const loaded = Boolean(author)
  useEffect(() => {
    if (!loaded || focusedFor.current === handle) return
    focusedFor.current = handle
    headingRef.current?.focus()
  }, [handle, loaded])

  const toggleFollow = async () => {
    if (working || !author) return
    setWorking(true)
    try {
      const out = await followAuthor(handle, !isFollowing)
      setFollowing(Boolean(out?.following))
      onMessage?.({ tone: 'ok', text: out?.following
        ? `Following ${author.label}. Their new templates show under Following, in Filter.`
        : `You no longer follow ${author.label}.` })
    } catch (err) {
      onMessage?.({ tone: 'error', text: refusalSentence(err, `Couldn't change whether you follow ${author.label}. Nothing was changed.`) })
    } finally {
      setWorking(false)
    }
  }

  if (error) return <LoadFailed what="this author's page" error={error} onRetry={refresh} />
  if (isLoading || !author) return <p className={p.note} role="status">Loading this author&apos;s page…</p>
  return (
    <section className={styles.section} aria-labelledby={`${uid}-author`} data-library-author={handle}>
      <div className={styles.authorHead}>
        <h3 className={styles.heading} id={`${uid}-author`} ref={headingRef} tabIndex={-1}>{author.label}</h3>
        <span className={p.note}>{Number(author.itemCount) || 0} published</span>
        {!author.mine && (
          <button type="button" className={p.btn}
            onClick={toggleFollow} disabled={working} aria-pressed={isFollowing}
            aria-label={`${isFollowing ? 'Following' : 'Follow'} ${author.label}`}>
            {isFollowing ? 'Following' : 'Follow'}
          </button>
        )}
      </div>
      {items.length ? (
        <ul className={p.cards} aria-label={`Published by ${author.label}`}>
          {/* No author door on the author's own page. */}
          {items.map((item) => (
            <LibraryCard key={item.id} {...cardProps} item={item} onMessage={onMessage} onOpenAuthor={undefined} />
          ))}
        </ul>
      ) : (
        <p className={p.note}>Nothing listed yet.</p>
      )}
    </section>
  )
}
