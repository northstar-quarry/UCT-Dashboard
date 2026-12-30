/**
 * ConnectTilesCompact — above the import window's drop zone: connect an app instead of dropping a file. Only the apps that are set
 * up on the server; the full list is Settings, Connections. With none set up only the file is spoken of, and it draws nothing until
 * that is known.
 */
import { useState } from 'react'
import UIcon from '../../../../components/ui/UIcon'
import useNoteConnectors, { NOTE_CONNECTOR_PROVIDERS } from '../../hooks/useNoteConnectors'
import ConnectWindow from './ConnectWindow'
import styles from './ConnectTilesCompact.module.css'

export default function ConnectTilesCompact() {
  const connectors = useNoteConnectors()
  const { providers, isLoading } = connectors
  const [connecting, setConnecting] = useState(null)   // the app whose connect window is open

  if (isLoading) return null
  const ready = NOTE_CONNECTOR_PROVIDERS.filter((p) => providers[p.key].configured)
  if (ready.length === 0) return <p className={styles.label}>Import a file below.</p>

  return (
    <div className={styles.wrap}>
      <p className={styles.label}>Connect an app and new notes come in by themselves, or import a file below.</p>
      <div className={styles.tiles}>
        {ready.map((p) => (providers[p.key].connected
          ? <span key={p.key} className={styles.done} data-testid={`connect-tile-${p.key}`}><UIcon name="check" size={13} gold={false} />{p.label} connected</span>
          : (
            <button key={p.key} type="button" className={styles.tile} data-testid={`connect-tile-${p.key}`} onClick={() => setConnecting(p)}>
              <UIcon name="link" size={13} gold={false} />Connect {p.label}
            </button>
          )))}
      </div>
      {connecting && <ConnectWindow app={connecting} connectors={connectors} importing onClose={() => setConnecting(null)} />}
    </div>
  )
}
