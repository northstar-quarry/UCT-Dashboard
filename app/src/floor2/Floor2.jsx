import { useState, useCallback, useRef, useEffect, lazy, Suspense } from 'react'
import './styles.css'
import { useAuth } from '../context/AuthContext'
import useDoorParam from '../hooks/useDoorParam'
import useSheetHistory from '../components/mobile/useSheetHistory'
import { CATEGORIES } from './data'
import ReportSheet from '../components/community/LazyReportSheet'
import {
  useFeed, useSearch, useFloorThread, useNotifications, useActivity, useFloorStatus,
  vote, react, bookmark, createThread, createComment, setAnswer, deleteThread,
  markNotificationsRead, textToDoc,
} from './hooks/useFloor'
import Header from './Header'
import Sidebar from './Sidebar'
import Feed from './Feed'
import PostDetail from './PostDetail'
import RightRail from './RightRail'
import Notifications from './Notifications'
import TickerHover from './TickerHover'
import ErrorState from '../components/ErrorState'
import { showAppToast } from '../lib/appToast'
import { failWords } from './failWords'

// The post composer arrives when a member opens it, not with every visit to /community (phone bytes budget,
// docs/test-data/phone-perf-budgets.json; App Store lane I4).
const Composer = lazy(() => import('./Composer'))
// Lane K: the agreement gate loads only for a member who has not agreed, and the block refresh only when a block
// happens: /community 20,548 -> 19,294 B gz (max 21,023, tools/phone_perf_budgets.py, 2026-12-20).
const AckGate = lazy(() => import('../pages/community/AckGate'))
const refreshBlocks = () => import('../lib/chatStreamManager').then(m => m.refreshBlocks()).catch(() => {})

// ---- raw-cache mutators (SWR caches hold the raw API JSON) -------------------
function rawVote(node, dir) {
  const my = node.my_vote || 0
  return my === dir
    ? { score: (node.score || 0) - dir, my_vote: 0 }
    : { score: (node.score || 0) + dir - my, my_vote: dir }
}
function rawReact(reactions, emoji) {
  const list = reactions || []
  const found = list.find((r) => r.emoji === emoji)
  if (found) {
    return list.map((r) => (r.emoji === emoji
      ? { ...r, reacted: !r.reacted, count: r.count + (r.reacted ? -1 : 1) } : r))
      .filter((r) => r.count > 0)
  }
  return [...list, { emoji, count: 1, reacted: true }]
}
const patchFeedItem = (m, id, patch) =>
  m((cur) => (cur ? { ...cur, threads: cur.threads.map((t) => (t.id === id ? { ...t, ...patch(t) } : t)) } : cur), { revalidate: false })
const removeFeedItem = (m, id) =>
  m((cur) => (cur ? { ...cur, threads: cur.threads.filter((t) => t.id !== id) } : cur), { revalidate: false })
const patchThreadTop = (m, patch) =>
  m((cur) => (cur ? { ...cur, ...patch(cur) } : cur), { revalidate: false })
const patchThreadPost = (m, pid, patch) =>
  m((cur) => (cur ? { ...cur, posts: cur.posts.map((p) => (p.id === pid ? { ...p, ...patch(p) } : p)) } : cur), { revalidate: false })

const catFlair = (key) => CATEGORIES.find((c) => c.key === key)?.flair || null

// TERM-038 slice 2: the F:<id> address door. `/community?thread=<id>` opens that post on
// arrival, the same detail view a click on a feed card opens. Read from window.location
// (the standalone floor2.html entry has no router). Honoured only while the address space
// rides the auth payload; unset, the param is ignored and the Floor opens on its feed.
const THREAD_PARAM = 'thread'
function threadFromUrl() {
  try {
    const v = new URLSearchParams(window.location.search).get(THREAD_PARAM) || ''
    return /^\d{1,12}$/.test(v) ? Number(v) : null
  } catch { return null }
}

export default function Floor2({ embedded = false }) {
  const { user, addressSpaceEnabled } = useAuth()
  const myId = user?.id
  const isMentor = user?.role === 'admin'
  const me = { id: myId, name: user?.display_name || (user?.email || 'You').split('@')[0], is_mentor: isMentor }

  const [arrival] = useState(() => (addressSpaceEnabled === true ? threadFromUrl() : null))
  const [view, setView] = useState(arrival ? 'detail' : 'feed')       // 'feed' | 'detail'
  const [activeId, setActiveId] = useState(arrival)
  // The door, through useDoorParam: strips the instruction (so a refresh after "back"
  // shows the feed) and, because it re-reads on every router location, a palette pick
  // made while the Floor is ALREADY open opens that post too. The arrival above only
  // saves the first paint a flash of the feed; re-applying the same id here is a no-op.
  useDoorParam(THREAD_PARAM, (v) => {
    if (!/^\d{1,12}$/.test(v)) return
    setActiveId(Number(v))
    setView('detail')
  }, { ready: addressSpaceEnabled === true })
  const [category, setCategory] = useState('all') // category key | myposts | bookmarks | notifications
  const [sort, setSort] = useState('hot')
  const [query, setQuery] = useState('')
  const [composerOpen, setComposerOpen] = useState(false)
  // iOS PR-5 (App Store Guideline 1.2): the Report sheet, opened by any card's Report action.
  const [report, setReport] = useState(null)   // { target: {kind, id}, authorId } | null
  // The community standards gate: nothing is written before a member agrees to the CURRENT
  // version (community_store.ACK_VERSION; the server refuses writes with 403 until then).
  const statusHook = useFloorStatus()

  const searching = query.trim().length > 0
  const isNotifView = category === 'notifications'
  const specialFilter = category === 'myposts' ? 'myposts'
    : category === 'bookmarks' ? 'bookmarks' : 'all'
  const flair = (specialFilter === 'all' && !isNotifView) ? catFlair(category) : null

  const feedHook = useFeed(flair, sort, specialFilter)
  const searchHook = useSearch(query)
  const threadHook = useFloorThread(view === 'detail' ? activeId : null)
  const notifHook = useNotifications(true)
  const actHook = useActivity(true)
  const railQuestions = useFeed('Question', 'new', 'all')

  const listPosts = searching ? searchHook.posts : feedHook.posts
  const listMutate = searching ? searchHook.mutate : feedHook.mutate

  // Wheel should only ever SCROLL this page, never zoom it (some mice emit
  // ctrl+wheel). Redirect to the scrollable under the pointer, else the middle.
  const rootRef = useRef(null)
  useEffect(() => {
    const el = rootRef.current
    if (!el) return
    const onWheel = (e) => {
      const mid = el.querySelector('.main')
      if (!mid) return
      const delta = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY
      let node = e.target; let inner = null
      while (node && node !== el) {
        const s = getComputedStyle(node)
        if (/(auto|scroll)/.test(s.overflowY) && node.scrollHeight > node.clientHeight) { inner = node; break }
        node = node.parentElement
      }
      if (e.ctrlKey) { e.preventDefault(); (inner || mid).scrollTop += delta; return }
      if (inner) return
      e.preventDefault(); mid.scrollTop += delta
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => el.removeEventListener('wheel', onWheel)
  }, [])

  const openPost = useCallback((id) => { setActiveId(id); setView('detail'); const m = rootRef.current?.querySelector('.main'); if (m) m.scrollTop = 0 }, [])
  const goFeed = useCallback(() => { setView('feed'); setActiveId(null) }, [])
  // Lane M: a post opened from the feed holds one history entry (useSheetHistory.js), so Back (Android, the iOS
  // edge-swipe, the browser) returns to the feed instead of leaving Community.
  useSheetHistory(view === 'detail', goFeed)
  const handleQuery = useCallback((q) => { setQuery(q); if (q.trim()) { setView('feed'); setActiveId(null) } }, [])

  // Opening Notifications clears the unread badge.
  useEffect(() => {
    if (isNotifView && notifHook.unseen > 0) {
      markNotificationsRead().then(() => notifHook.mutate()).catch(() => {})
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isNotifView, notifHook.unseen])

  // ---- feed dispatch (feed cards) -------------------------------------------
  const feedDispatch = useCallback((a) => {
    switch (a.type) {
      case 'VOTE_POST':
        patchFeedItem(listMutate, a.postId, (t) => rawVote(t, a.dir))
        vote('thread', a.postId, a.dir).catch(() => listMutate())
        break
      case 'REACT_POST':
        patchFeedItem(listMutate, a.postId, (t) => ({ reactions: rawReact(t.reactions, a.emoji) }))
        react('thread', a.postId, a.emoji).catch(() => listMutate())
        break
      case 'SAVE_POST': {
        const cur = listPosts.find((p) => p.id === a.postId)
        const willBe = !cur?.saved
        patchFeedItem(listMutate, a.postId, () => ({ bookmarked: willBe }))
        bookmark(a.postId).then(() => { if (specialFilter === 'bookmarks') listMutate() }).catch(() => listMutate())
        break
      }
      case 'DELETE_POST':
        removeFeedItem(listMutate, a.postId)
        deleteThread(a.postId).catch(() => listMutate())
        break
      case 'REPORT':
        setReport({ target: a.target, authorId: a.authorId })
        break
      default: break
    }
  }, [listMutate, listPosts, specialFilter])

  // ---- detail dispatch (open thread + its comments) -------------------------
  const detailDispatch = useCallback((a) => {
    const tm = threadHook.mutate
    switch (a.type) {
      case 'VOTE_POST':
        patchThreadTop(tm, (t) => rawVote(t, a.dir))
        vote('thread', a.postId, a.dir).catch(() => tm())
        break
      case 'REACT_POST':
        patchThreadTop(tm, (t) => ({ reactions: rawReact(t.reactions, a.emoji) }))
        react('thread', a.postId, a.emoji).catch(() => tm())
        break
      case 'SAVE_POST': {
        const willBe = !threadHook.post?.saved
        patchThreadTop(tm, () => ({ bookmarked: willBe }))
        bookmark(a.postId).catch(() => tm())
        break
      }
      case 'VOTE_COMMENT':
        patchThreadPost(tm, a.commentId, (p) => rawVote(p, a.dir))
        vote('post', a.commentId, a.dir).catch(() => tm())
        break
      case 'REACT_COMMENT':
        patchThreadPost(tm, a.commentId, (p) => ({ reactions: rawReact(p.reactions, a.emoji) }))
        react('post', a.commentId, a.emoji).catch(() => tm())
        break
      case 'ADD_COMMENT': {
        const text = (a.body || '').trim()
        const chart = a.chart || null
        const body = text ? textToDoc(text) : textToDoc(chart ? `$${chart.ticker}` : '')
        createComment(a.postId, { body, parentId: a.parentId, chart })
          .then(() => { tm(); feedHook.mutate(); railQuestions.mutate() })
          .catch((e) => showAppToast(failWords('reply', e)))
        break
      }
      case 'REPORT':
        setReport({ target: a.target, authorId: a.authorId })
        break
      case 'MARK_ANSWER':
        setAnswer(a.postId, a.commentId)
          .then(() => { tm(); feedHook.mutate(); railQuestions.mutate() })
          .catch((e) => showAppToast(failWords('answer', e)))
        break
      default: break
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [threadHook.mutate, threadHook.post])

  const submitPost = useCallback(async (payload) => {
    try {
      await createThread({
        title: payload.title, body: payload.body, flair: payload.flair,
        tickers: payload.tickers, chart: payload.chart,
      })
      setComposerOpen(false); setCategory('all'); setSort('new'); setQuery(''); setView('feed')
      feedHook.mutate(); actHook.mutate(); railQuestions.mutate()
    } catch (e) { showAppToast(failWords('post', e)) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [feedHook, actHook, railQuestions])

  const activePost = threadHook.post

  return (
    <div ref={rootRef} className={`floorx ${embedded ? 'embedded' : 'standalone'}`}>
      <Header
        embedded={embedded} me={me}
        query={query} setQuery={handleQuery}
        notifUnread={notifHook.unseen}
        onNav={(k) => { setCategory(k); setQuery(''); goFeed() }}
        onBrand={() => { goFeed(); setCategory('all'); setQuery('') }}
        onNew={() => setComposerOpen(true)}
      />
      <div className="shell">
        <Sidebar
          view={category} me={me} notifUnread={notifHook.unseen}
          onPick={(k) => { setCategory(k); setQuery(''); goFeed() }}
        />
        <main className="main">
          {view === 'detail' ? (
            activePost ? (
              <PostDetail
                post={activePost} dispatch={detailDispatch} onBack={goFeed} me={me}
                canAnswer={activePost.author === myId || isMentor}
              />
            ) : (
              threadHook.error && threadHook.error.status !== 404
                // a failed read is not "Post not found": say it did not load, and ask again
                ? <ErrorState compact message="This post didn't load." onRetry={() => threadHook.mutate()} />
                : <div className="empty"><h3>{threadHook.error ? 'Post not found' : 'Loading…'}</h3></div>
            )
          ) : isNotifView ? (
            <Notifications
              notifications={notifHook.notifications}
              onOpen={openPost}
              onMarkAll={() => markNotificationsRead().then(() => notifHook.mutate())}
            />
          ) : (
            <Feed
              posts={listPosts} sort={sort} setSort={setSort}
              searching={searching} query={query} myId={myId}
              loading={searching ? searchHook.isLoading : feedHook.isLoading}
              error={searching ? searchHook.error : feedHook.error} onRetry={() => listMutate()}
              onOpen={openPost} dispatch={feedDispatch}
              showSort={specialFilter === 'all' && !searching}
            />
          )}
        </main>
        <RightRail questions={railQuestions.posts} activity={actHook.activity} onOpen={openPost} />
      </div>
      <TickerHover rootRef={rootRef} />
      {composerOpen && (
        <Suspense fallback={null}>
          <Composer onClose={() => setComposerOpen(false)} onSubmit={submitPost} />
        </Suspense>
      )}
      <ReportSheet
        open={!!report} target={report?.target} authorId={report?.authorId}
        canBlock={!!statusHook.data?.block_enabled}
        onClose={() => setReport(null)}
        onDone={({ blocked } = {}) => {
          // Blocking the author of the open post: it is gone for this member, so go back.
          if (blocked && report?.target?.kind === 'thread' && activePost?.id === report.target.id) goFeed()
          if (blocked) refreshBlocks()
          listMutate(); threadHook.mutate()
        }}
      />
      {statusHook.data && !statusHook.data.acked && (
        <Suspense fallback={null}>
          <AckGate status={statusHook.data} onAcked={() => statusHook.mutate()} />
        </Suspense>
      )}
    </div>
  )
}
