/**
 * NoteConnectorsTrustStrip — on the Notebook, how the connected apps are doing, in the words of Settings: a line for each source
 * that needs the member, or one quiet line for all of them together. Each leads to Settings, Connections. Nothing at all
 * without a source.
 */
import useNoteConnectors, { NOTE_CONNECTOR_PROVIDERS } from '../../hooks/useNoteConnectors'
import LoadFailed from '../LoadFailed'
import UIcon from '../../../../components/ui/UIcon'
import { inside } from '../analytics/partWords'
import { CONNECTIONS } from '../trust/brokerWords'
import { sourceState } from './connectorWords'
import styles from './NoteConnectorsTrustStrip.module.css'

/** "Roam Research", "Roam Research and Notion", "Roam Research, Craft and Notion" */
const together = (names) => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0])

/** All is well: the apps that sync, and the state of the one that is furthest behind. */
function quietLine(sources) {
  const on = sources.filter((s) => s.syncEnabled !== false)
  const of = on.length ? on : sources
  const last = of.find((s) => s.syncing) || [...of].sort((a, b) => (Date.parse(a.lastSyncAt) || 0) - (Date.parse(b.lastSyncAt) || 0))[0]
  return { id: 'all', name: together([...new Set(of.map((s) => s.app))]), words: last.words, conflicts: 0 }
}

export default function NoteConnectorsTrustStrip() {
  const { providers, isLoading, error, refresh } = useNoteConnectors()
  if (isLoading) return null
  // A failed read is said, never taken for "no connected apps".
  if (error) return <LoadFailed compact what="the sync status of your connected apps" error={error} onRetry={refresh} />
  const sources = NOTE_CONNECTOR_PROVIDERS.flatMap(({ key, label }) => {
    const own = providers[key]?.sources || []
    // Two sources of one app go by their own names too.
    return own.map((s) => ({ ...s, ...sourceState(s), app: label, name: own.length > 1 && s.displayName ? `${label}, ${s.displayName}` : label, conflicts: s.counts.conflicts || 0 }))
  })
  if (sources.length === 0) return null
  const wanting = sources.filter((s) => s.level || s.conflicts)

  return (
    <div className={styles.strip} role="group" aria-label="Note connectors sync status">
      <UIcon name="link" size={13} gold={false} />
      <div className={styles.lines}>
        {(wanting.length ? wanting : [quietLine(sources)]).map((s) => (
          <a key={s.id} className={styles.line} href={CONNECTIONS}>
            {s.name} · {(s.level || !s.conflicts) && <span data-level={s.level}>{inside(s.words)}</span>}
            {s.conflicts > 0 && <span data-level="2">{s.level ? ' · ' : ''}{s.conflicts} conflict{s.conflicts === 1 ? '' : 's'}</span>}
          </a>
        ))}
      </div>
    </div>
  )
}
