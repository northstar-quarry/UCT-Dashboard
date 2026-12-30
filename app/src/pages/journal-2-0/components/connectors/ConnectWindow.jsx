/** The window that connects one note app, by what that app needs: a sign-in of its own, something pasted, or a code for its plugin.
 *  `app`: its row in NOTE_CONNECTOR_PROVIDERS. `connectors`: what useNoteConnectors() gave. */
import { Link } from 'react-router-dom'
import ConnectConsentPanel from './ConnectConsentPanel'
import ConnectTokenModal from './ConnectTokenModal'
import ObsidianConnectModal from './ObsidianConnectModal'
import { ENEX_IMPORT_HREF, EVERNOTE_ENEX_OFFER, PROVIDER_CONNECT_NOTES } from './evernoteCopy'
import c from './connections.module.css'

export default function ConnectWindow({ app, connectors, importing = false, onClose }) {
  const { startOAuth, connectToken, mintConnectCode, obsidianAttachments, refresh } = connectors
  if (app.tokenKind === 'oauth') {
    return (
      <ConnectConsentPanel providerLabel={app.label} notes={PROVIDER_CONNECT_NOTES[app.key]} onConfirm={() => startOAuth(app.key)} onClose={onClose}
        offer={app.key === 'evernote' && !importing && <p className={c.words}><Link to={ENEX_IMPORT_HREF} className={c.link}>{EVERNOTE_ENEX_OFFER}</Link></p>} />
    )
  }
  if (app.tokenKind === 'device') {
    return <ObsidianConnectModal providerLabel={app.label} mintConnectCode={mintConnectCode} attachments={obsidianAttachments} onClose={onClose} />
  }
  return <ConnectTokenModal provider={app.key} providerLabel={app.label} connectToken={connectToken} onConnected={refresh} onClose={onClose} />
}
