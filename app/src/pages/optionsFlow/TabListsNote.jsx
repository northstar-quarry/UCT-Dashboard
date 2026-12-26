import styles from './TabListsNote.module.css'

/** What an open tab says while its trades are on the way, or when they did not come. */
export default function TabListsNote({ lists }) {
  if (!lists.status) return null
  return (
    <div className={styles.note} role="status">
      {lists.status === 'loading' ? 'Loading the trades for this view\u2026' : (
        <>
          <span>The trades for this view did not load.</span>
          <button type="button" className={styles.again} onClick={lists.retry}>Try again</button>
        </>
      )}
    </div>
  )
}
