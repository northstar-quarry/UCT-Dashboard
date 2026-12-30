/**
 * SourceRow — one source of a connected note app (a graph, a vault, a workspace), under the app's name: how it is doing, what the
 * last sync brought, Sync now, on or off, and what did not come over. Its words are in connectorWords.js.
 *
 * `onReconnect` opens the app's own connect window again: the server heals a broken connection on a fresh connect, so nobody has
 * to disconnect first. `syncOff`: the server will not sync this app for this member now, so only the facts are shown.
 */
import { useEffect, useRef, useState } from 'react'
import UIcon from '../../../../components/ui/UIcon'
import { SkeletonLine } from '../../../../components/Skeleton'
import { ago } from '../trust/brokerWords'
import { countWords, refused, sourceState } from './connectorWords'
import c from './connections.module.css'
import styles from './ConnectedAppsCard.module.css'

// What a Sync now press says when the server runs it in the background (an app whose sync can wait out a limit). Never an error.
export const BACKGROUND_SYNC_NOTICE = 'Syncing in the background. Progress shows here as notes come in.'

const notes = (n, one, many) => `${n.toLocaleString('en-US')} ${n === 1 ? `note ${one}` : `notes ${many}`}`

/** What became of the check for notes removed in the app, when there is something to say. */
function removalWords(check, label) {
  if (!check) return null
  // A refusal arrives with `ran: true` (the app was read, the answer was not believed), so it is looked at first.
  if (check.reason === 'refused') return `Couldn't confirm removals this time: ${label} returned far fewer notes than expected, so nothing was changed.`
  if (check.ran) return null
  if (check.reason === 'rate_limited') {
    const at = new Date(check.nextAllowedAt || NaN)
    const when = Number.isNaN(at.getTime()) ? 'in a few minutes' : `after ${at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`
    return `Removals were checked less than 10 minutes ago, so this sync brought in new and edited notes only. Press Sync now again ${when} to check for removals.`
  }
  if (check.reason === 'enumeration_failed') return `Couldn't check ${label} for removals this time. New and edited notes were still synced.`
  return null
}

export default function SourceRow({ source, providerLabel = 'the source app', onSync, onTogglePause, onReconnect, onLoadLog, syncOff = false }) {
  const [syncing, setSyncing] = useState(false)
  const [switching, setSwitching] = useState(false)
  const [notice, setNotice] = useState(null)   // { words, level? }: what came of the last press
  const [runs, setRuns] = useState(0)
  const [open, setOpen] = useState(false)      // the recent syncs
  const name = source.displayName || source.remoteId
  const state = sourceState(source)
  const { counts } = source
  const brought = countWords({ created: counts.notesCreated, updated: counts.notesUpdated, skipped: counts.notesSkipped })
  const conflicts = counts.conflicts || 0
  const removed = counts.sourceDeleted || 0
  const pending = source.pendingRemoval || 0
  const failures = source.lastFailureCount || 0
  // Still importing, or to be connected again: the words above say it already.
  const why = source.status !== 'broken' && source.lastSyncStatus !== 'importing' && source.lastSyncError
  const hasLog = !!onLoadLog && (!!source.lastSyncAt || failures > 0 || source.lastFailuresUnreadable)
  const missed = failures > 0 ? `Recent syncs, ${failures} ${failures === 1 ? 'item' : 'items'} didn't come over`
    : source.lastFailuresUnreadable ? "Recent syncs, details of the last one couldn't be read" : null
  const chevron = <UIcon name={open ? 'chevronUp' : 'chevronDown'} size={13} gold={false} />

  const sync = async () => {
    setSyncing(true)
    setNotice(null)
    try {
      const result = await onSync(source)
      const words = result?.status === 'started' ? BACKGROUND_SYNC_NOTICE : removalWords(result?.removalCheck, providerLabel)
      setNotice(words && { words })
      setRuns((n) => n + 1)
    } catch (err) {
      setNotice({ words: refused(err, providerLabel, 'The sync did not work. Try again in a few minutes.'), level: err?.status === 409 ? undefined : 3 })
    } finally {
      setSyncing(false)
    }
  }

  const toggle = async () => {
    setSwitching(true)
    setNotice(null)
    try {
      await onTogglePause(source)
    } catch {
      setNotice({ words: `Couldn't turn syncing ${source.syncEnabled ? 'off' : 'on'}. Try again.`, level: 3 })
    } finally {
      setSwitching(false)
    }
  }

  return (
    <div className={`${c.row} ${styles.source}`}>
      <div className={`${c.who} ${styles.facts}`}>
        <p className={c.note}>
          {name !== providerLabel && <b>{name}</b>}
          <span data-level={state.level}>{state.words}</span>
          {brought && <span>{brought}</span>}
        </p>
        {hasLog && !missed && <button type="button" className={c.icon} aria-label="Recent syncs" title="Recent syncs" aria-expanded={open} onClick={() => setOpen(!open)}>{chevron}</button>}
      </div>
      {!syncOff && (
        <div className={c.acts}>
          {source.status === 'broken' && onReconnect ? (
            <button type="button" className={c.main} onClick={() => onReconnect(source)}>Connect again</button>
          ) : (
            <>
              <button type="button" className={c.btn} disabled={syncing} onClick={sync}>{syncing ? 'Syncing…' : 'Sync now'}</button>
              <label className={c.tick}>
                <input type="checkbox" aria-label={`Sync ${name} from ${providerLabel}`} checked={!!source.syncEnabled} disabled={switching} onChange={toggle} />
                Sync
              </label>
            </>
          )}
        </div>
      )}

      {notice && <p className={c.said} data-level={notice.level} role="status">{notice.words}</p>}
      {why && <p className={c.said}>{why}</p>}
      {/* A number alone helps nobody: each of these says where the notes are. */}
      {conflicts > 0 && <p className={c.said}>{notes(conflicts, 'has two versions', 'have two versions')}, both tagged <code>sync-conflict</code>. Open the Tags panel in your Notebook and keep the one you want.</p>}
      {removed > 0 && <p className={c.said}>{notes(removed, 'was', 'were')} removed in {providerLabel} and {removed === 1 ? 'is' : 'are'} still here, tagged <code>source-deleted</code>. Open the Tags panel in your Notebook to keep or delete {removed === 1 ? 'it' : 'them'}.</p>}
      {pending > 0 && <p className={c.said}>{notes(pending, 'looks', 'look')} removed in {providerLabel}. The next check makes sure.</p>}
      {/* Only an explicit false: null is an older server. */}
      {source.provider === 'obsidian' && source.pluginSupportsAttachments === false && (
        <p className={c.said}>Images and files from this vault are not syncing yet. Update UCT Notebook Sync in Obsidian to bring them over (Settings, Community plugins, Check for updates).</p>
      )}
      {/* Something did not come over: the door to it is said in words. Else it is the arrow beside the facts. */}
      {hasLog && missed && <p className={c.said}><button type="button" className={`${c.plain} ${styles.fold}`} aria-expanded={open} onClick={() => setOpen(!open)}>{missed}{chevron}</button></p>}
      {hasLog && <RecentSyncs open={open} source={source} onLoadLog={onLoadLog} stamp={`${source.lastSyncAt}|${runs}`} />}
    </div>
  )
}

/** The last syncs, read at the first look and again once `stamp` says there was another: at once while they are open, else at
 *  the next look. */
function RecentSyncs({ open, source, stamp, onLoadLog }) {
  const [tries, setTries] = useState(0)
  const [read, setRead] = useState(null)   // { key, rows } | { key, failed: true }
  const key = `${stamp}#${tries}`
  const log = read?.key === key ? read : null   // null while it is read
  const ask = useRef(null)
  useEffect(() => { ask.current = () => onLoadLog(source) })
  useEffect(() => {
    if (!open || log) return undefined
    let on = true
    const load = async () => {
      let next
      try {
        const rows = await ask.current()
        next = { key, rows: Array.isArray(rows) ? rows : [] }
      } catch {
        next = { key, failed: true }
      }
      if (on) setRead(next)
    }
    load()
    return () => { on = false }
  }, [open, log, key])

  if (!open) return null
  return (
    <div className={c.said}>
      {!log && <div className={styles.log}><SkeletonLine width="70%" height={12} /><SkeletonLine width="50%" height={12} /></div>}
      {log?.failed && <p className={styles.log}>Couldn&rsquo;t load the recent syncs. <button type="button" className={c.btn} onClick={() => setTries((n) => n + 1)}>Try again</button></p>}
      {log?.rows && (
        <ul className={styles.log}>
          {log.rows.length === 0 && <li>No syncs yet.</li>}
          {log.rows.map((r, i) => (
            <li key={r.id ?? i}>
              {ago(r.at)}: {countWords(r) || 'nothing new'}
              {r.failuresUnreadable && <p>What did not come over in this sync couldn&rsquo;t be read.</p>}
              {r.failures.map((x, j) => <p key={j}>{`${x.noteTitle}: ${x.name && x.name !== x.noteTitle ? `${x.name}, ` : ''}${x.reason}`}</p>)}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
