import { useEffect, useMemo, useRef, useState } from 'react'
import { mutate as mutateSWR } from 'swr'
import ChoiceMenu from '../../../../components/chart/ChoiceMenu'
import { useIsTouch } from '../../../../hooks/useBreakpoint'
import UIcon from '../../../../components/ui/UIcon'
import { SkeletonLine } from '../../../../components/Skeleton'
import {
  fetchRecent, resolveLink, saveTweets, groupByDay, postAge, isPostLink, setPendingFocus,
  authorInitials, splitCashtags, discardEmptyNote,
} from '../../lib/tweetImportHelpers'
import { createNoteViaApi } from '../../lib/noteCreation'
import { settleNoteWrite } from '../../lib/offline/settleNoteWrite'
import { TOOLBAR_ICON } from '../../lib/notebookIcons'
import useNoteExcerpts from '../../hooks/useNoteExcerpts'
import LoadFailed from '../LoadFailed'
import PoliteStatus from './PoliteStatus'
import { serverSentence } from './styles/styleErrors'
import Window from './library/Window'
import p from './library/parts.module.css'
import styles from './ImportTweetSheet.module.css'

const NEW_NOTE = '__new__'
const MAX_POSTS = 20
const LINK_WAIT_MS = 180
const NOT_A_LINK = "That doesn't look like a link to a post on X."
const AT_MOST = `Import at most ${MAX_POSTS} posts at a time.`
const KINDS = [
  { value: '', label: 'Every kind' }, { value: 'news', label: 'Headlines' }, { value: 'commentary', label: 'Theses and takes' },
]
/** The one field takes a link or words to look for: an address is a link, anything else is words. */
const looksLikeLink = (text) => /^\s*(https?:\/\/|www\.|(mobile\.)?(x|twitter)\.com\/)/i.test(text)

function Avatar({ post }) {
  const [failed, setFailed] = useState(false)
  if (post.avatarUrl && !failed) {
    return <img className={styles.avatar} src={post.avatarUrl} alt="" loading="lazy" onError={() => setFailed(true)} />
  }
  return <span className={styles.avatar} aria-hidden="true">{authorInitials(post.name)}</span>
}

/** The post's words, with its cashtags brighter. */
function PostText({ text }) {
  return splitCashtags(text).map((part, i) => (
    i % 2 ? <span key={i} className={styles.cash}>{part}</span> : part
  ))
}

/** One row of the list: the whole row ticks it. Not the note's card: that is a separate component. */
function PostRow({ post, ticked, already, onToggle }) {
  const media = Array.isArray(post.media) ? post.media[0] : null
  return (
    <label className={`${styles.post} ${already ? styles.already : ''}`}>
      <input type="checkbox" checked={ticked} disabled={already} onChange={() => onToggle(post.id)} />
      <Avatar post={post} />
      <span className={styles.postMain}>
        <span className={styles.postLine}>
          <b className={styles.name}>{post.name}</b>
          <span className={styles.handle}>@{post.handle} · {postAge(post.postedAt)}</span>
        </span>
        <span className={styles.postText}><PostText text={post.text} /></span>
        {media && <img className={styles.postImage} src={media} alt="" loading="lazy" />}
        {already
          ? <span className={styles.tag}>Already in this note</span>
          : post.savedInNote && <span className={styles.tag}>Saved in one of your notes</span>}
      </span>
    </label>
  )
}

/**
 * Import a tweet: posts UCT already holds, or a pasted link, into a note as cited excerpts.
 * Nothing is saved until Import is pressed.
 *
 * Two doors, one sheet (`TweetDoors.jsx`, which loads this file on use): the ticker page, where
 * the member picks the note, and the editor's /tweet and toolbar button, where the note is the
 * open one and the cards land at the caret.
 */
export default function ImportTweetSheet({
  open, onClose, symbol = '', notes = null, fixedNoteId = null, noteTitle = '', onSaved, onOpenNote,
}) {
  const isTouch = useIsTouch()
  const [scope, setScope] = useState(symbol ? 'ticker' : 'all')
  const [kind, setKind] = useState('')
  const [text, setText] = useState('')
  const [posts, setPosts] = useState(null)
  const [loadError, setLoadError] = useState(null)
  const [asked, setAsked] = useState(0)
  const [linkError, setLinkError] = useState('')
  const [resolving, setResolving] = useState(0)
  const [linked, setLinked] = useState([])
  const [ticked, setTicked] = useState([])
  const [dest, setDest] = useState(NEW_NOTE)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [result, setResult] = useState(null)
  const linkTimer = useRef(0)
  const live = useRef(true)
  // A save that failed after its note was created retries into THAT note, never a second one.
  const createdNote = useRef(null)
  const createdNoteHasPosts = useRef(false)
  const importing = useRef(false)

  // Closing after every attempt failed: the note this sheet made holds nothing, so it goes. A save
  // still running may yet land in it, so that case keeps the note.
  useEffect(() => {
    if (!open) return undefined
    return () => {
      const id = createdNote.current
      if (id && !createdNoteHasPosts.current && !importing.current) discardEmptyNote(id).catch(() => {})
    }
  }, [open])

  useEffect(() => {
    live.current = true
    return () => { live.current = false; clearTimeout(linkTimer.current) }
  }, [])

  const { excerpts } = useNoteExcerpts(open ? fixedNoteId : null)
  const already = useMemo(
    () => new Set(excerpts.map((x) => x?.tweet?.tweetId).filter(Boolean).map(String)), [excerpts])
  const alreadyRef = useRef(already)
  alreadyRef.current = already
  const tickedRef = useRef(ticked)
  tickedRef.current = ticked

  useEffect(() => {
    if (!open) return
    setScope(symbol ? 'ticker' : 'all')
    setKind('')
    setText('')
    setLinkError('')
    setLinked([])
    setTicked([])
    setDest(NEW_NOTE)
    setError('')
    setResult(null)
    createdNote.current = null
    createdNoteHasPosts.current = false
  }, [open, symbol])

  useEffect(() => {
    if (!open) return undefined
    let current = true
    setPosts(null)
    setLoadError(null)
    fetchRecent({ symbol, scope })
      .then((found) => { if (current) setPosts(found) })
      .catch((e) => { if (current) { setPosts([]); setLoadError(e) } })
    return () => { current = false }
  }, [open, scope, symbol, asked])

  const toggle = (id) => {
    if (already.has(id)) return
    setError('')
    if (ticked.includes(id)) {
      setTicked(ticked.filter((x) => x !== id))
    } else if (ticked.length >= MAX_POSTS) {
      setError(AT_MOST)
    } else {
      setTicked([...ticked, id])
    }
  }

  const handleLink = async (value) => {
    const url = value.trim()
    setLinkError('')
    if (!url) return
    if (!isPostLink(url)) {
      setLinkError(NOT_A_LINK)
      return
    }
    setResolving((n) => n + 1)
    try {
      const post = await resolveLink(url)
      if (!live.current || !post) return
      setLinked((prev) => (prev.some((x) => x.id === post.id) ? prev : [post, ...prev]))
      setText((current) => (current.trim() === url ? '' : current))
      if (!alreadyRef.current.has(post.id) && !tickedRef.current.includes(post.id)
        && tickedRef.current.length < MAX_POSTS) {
        setTicked((prev) => (prev.includes(post.id) ? prev : [...prev, post.id]))
      }
    } catch (e) {
      if (live.current) setLinkError(serverSentence(e, "Couldn't read that post. Try again."))
    } finally {
      if (live.current) setResolving((n) => n - 1)
    }
  }

  const onText = (value) => {
    setText(value)
    setLinkError('')
    setError('')
    clearTimeout(linkTimer.current)
    if (looksLikeLink(value)) linkTimer.current = setTimeout(() => handleLink(value), LINK_WAIT_MS)
  }

  const query = looksLikeLink(text) ? '' : text.trim().toLowerCase()
  const linkedIds = useMemo(() => new Set(linked.map((x) => x.id)), [linked])
  const visible = useMemo(() => (posts || []).filter((x) => !linkedIds.has(x.id)
    && (!kind || x.kind === kind)
    && (!query || `${x.text} ${x.name} ${x.handle}`.toLowerCase().includes(query))), [posts, linkedIds, kind, query])
  const days = useMemo(() => groupByDay(visible), [visible])

  const selected = ticked.filter((id) => !already.has(id))
  const count = selected.length

  const doImport = async () => {
    if (!count || saving) return
    const tweetIds = selected
    setSaving(true)
    importing.current = true
    setError('')
    setResult(null)
    try {
      let noteId = fixedNoteId || dest
      if (!fixedNoteId && dest === NEW_NOTE) {
        if (!createdNote.current) {
          const created = await createNoteViaApi({ title: `${symbol}: what people are saying`, ticker: symbol })
          createdNote.current = created.id
        }
        noteId = createdNote.current
      }
      const out = await saveTweets({ noteId, tweetIds })
      createdNoteHasPosts.current = true
      // The save ADVANCED the note, on every 200, `stopped` included. Land that revision, or the
      // offline queue reads the member's own write as somebody else's and forks the note.
      await settleNoteWrite(noteId, out)
      const saved = Array.isArray(out?.excerpts) ? out.excerpts.filter(Boolean) : []
      if (saved[0]?.id) setPendingFocus(saved[0].id)
      mutateSWR(`/api/j2/notes/${noteId}/excerpts`)
      onSaved?.(out, noteId)
      const warnings = Array.isArray(out?.warnings) ? out.warnings : []
      if (out?.stopped || warnings.length) {
        const landed = new Set(saved.map((x) => String(x?.tweet?.tweetId)))
        setTicked(out?.stopped ? tweetIds.filter((id) => !landed.has(id)) : [])
        setResult({ noteId, saved: saved.length, warnings, stopped: out?.stopped || '' })
      } else {
        onClose?.()
        if (onOpenNote && !fixedNoteId) onOpenNote({ id: noteId })
      }
    } catch (e) {
      setError(serverSentence(e, "Couldn't import those posts. Your note is unchanged."))
    } finally {
      importing.current = false
      setSaving(false)
    }
  }

  const row = (post) => (
    <PostRow key={post.id} post={post} ticked={selected.includes(post.id)}
      already={already.has(post.id)} onToggle={toggle} />
  )
  const nothingToShow = posts !== null && !visible.length && !linked.length && !resolving && !loadError

  const narrowed = Boolean(query || kind)

  return (
    <Window open={open} onClose={onClose} title="Import a tweet" maxWidth={640} steady footer={(
      <>
        {fixedNoteId ? (
          <span className={styles.dest}>Adding to <b>{noteTitle?.trim() || 'this note'}</b></span>
        ) : (
          <span className={styles.dest}>
            Save to
            <ChoiceMenu ariaLabel="Save to" value={dest} onChange={setDest} options={[
              { value: NEW_NOTE, label: `New ${symbol} note` },
              ...(notes || []).map((n) => ({ value: n.id, label: n.title?.trim() || 'Untitled' })),
            ]} />
          </span>
        )}
        <button type="button" className={`${p.btn} ${p.main}`} onClick={doImport} disabled={!count || saving}>
          {saving ? 'Importing…' : `Import${count > 1 ? ` ${count} posts` : ''}`}
        </button>
      </>
    )}>
      <div className={p.searchBar}>
        <span className={p.search}>
          <UIcon name="search" {...TOOLBAR_ICON} className={p.searchIcon} />
          <input className={`${p.input} ${p.searchInput}`} type="text" autoComplete="off" autoFocus={!isTouch}
            aria-label="Paste a link to a post on X, or search" placeholder="Paste a link to a post on X, or search"
            value={text} onChange={(e) => onText(e.target.value)} />
        </span>
        {symbol && (
          <ChoiceMenu ariaLabel="Posts" btnClassName={p.quietChoice} value={scope} onChange={setScope}
            options={[{ value: 'ticker', label: `About ${symbol}` }, { value: 'all', label: 'All recent' }]} />
        )}
        <ChoiceMenu ariaLabel="Kind" btnClassName={p.quietChoice} value={kind} onChange={setKind} options={KINDS} />
        {linkError && <p className={`${p.error} ${styles.said}`} role="alert">{linkError}</p>}
        {error && <p className={`${p.band} ${p.error} ${styles.said}`} role="alert">{error}</p>}
        {result && (
          <div className={`${p.band} ${styles.said}`} role="status" data-import-result="">
            <span className={p.bandText}>
              {result.stopped || `${result.saved === 1 ? '1 post' : `${result.saved} posts`} imported.`}
              {result.warnings.map((w) => <span key={w} className={styles.warning}>{w}</span>)}
            </span>
            {onOpenNote && !fixedNoteId && (
              <button type="button" className={p.btn}
                onClick={() => { onClose?.(); onOpenNote({ id: result.noteId }) }}>Open the note</button>
            )}
          </div>
        )}
      </div>
      <PoliteStatus text={query ? `${visible.length} ${visible.length === 1 ? 'post matches' : 'posts match'}.` : ''} />

      {(resolving > 0 || linked.length > 0) && (
        <div role="group" aria-label="From your link">
          <div className={styles.day}>From your link</div>
          {resolving > 0 && <div className={styles.waiting} aria-hidden="true"><SkeletonLine width="40%" height={12} /><SkeletonLine width="90%" height={12} /></div>}
          {linked.map(row)}
        </div>
      )}
      {posts === null && (
        <div role="status" aria-label="Loading posts">
          {[0, 1, 2].map((i) => (
            <div key={i} className={styles.waiting}><SkeletonLine width="40%" height={12} /><SkeletonLine width="90%" height={12} /></div>
          ))}
        </div>
      )}
      {days.map((group) => (
        <div key={group.day} role="group" aria-label={group.day}>
          <div className={styles.day}>{group.day}</div>
          {group.posts.map(row)}
        </div>
      ))}
      {loadError && <LoadFailed compact what="the recent posts" error={loadError} onRetry={() => setAsked((n) => n + 1)} />}
      {nothingToShow && (
        <p className={p.note}>
          {narrowed ? 'No recent posts match.' : `No recent posts${symbol && scope === 'ticker' ? ` about ${symbol}` : ''}.`} Paste a link above to bring in any post.
        </p>
      )}
    </Window>
  )
}
