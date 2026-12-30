/**
 * ObsidianConnectModal — a code that connects an Obsidian vault. Obsidian lives on the member's computer: there is nothing to
 * paste here and nowhere to be sent, so the plugin there gets a code from here. First what leaves the computer, the plugin
 * and the box to tick; then the code, shown once.
 *
 * ⛔ A code is made ONLY by the press on Generate code, never in an effect: a render must not burn a second one. The window opens
 * afresh every time, so a code never outlives it.
 */
import { useState } from 'react'
import UIcon from '../../../../components/ui/UIcon'
import { CancelButton, FormWindow, MainButton } from '../formParts'
import f from '../formParts.module.css'
import { refused } from './connectorWords'
import c from './connections.module.css'

const PLUGIN_URL = 'https://github.com/unchartedterritory5995-cyber/obsidian-uct-notebook-sync/releases/latest'

// `attachments`: whether the server takes images and files for THIS member (`/status`). Without it the window says so: it never
// promises what will not arrive.
export default function ObsidianConnectModal({ providerLabel: label = 'Obsidian', mintConnectCode, onClose, attachments = false }) {
  const [agreed, setAgreed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const [minted, setMinted] = useState(null)   // { connectCode, expiresInSeconds }
  const [copied, setCopied] = useState(false)
  const close = () => { if (!busy) onClose() }

  // The next thing the member does with a code is paste it, so it is copied as it is made; where the browser refuses, the code is
  // there to select.
  const copy = async (code) => {
    try {
      await navigator.clipboard.writeText(code)
      setCopied(true)
      setTimeout(() => setCopied(false), 2000)
    } catch { /* it stays on the screen */ }
  }

  const generate = async () => {
    setBusy(true)
    setProblem('')
    try {
      const result = await mintConnectCode('obsidian')
      if (!result?.connectCode) throw new Error('no code')
      setMinted(result)
      await copy(result.connectCode)
    } catch (err) {
      setProblem(refused(err, label, 'No code could be made. Try again in a few minutes.'))
    } finally {
      setBusy(false)
    }
  }

  if (minted) {
    const { connectCode: code, expiresInSeconds: left } = minted
    return (
      <FormWindow title={`Connect ${label}`} onClose={close} foot={<MainButton onClick={close}>Done</MainButton>}>
        <p className={c.words}>Paste this code into the {label} plugin now. For your security it is not shown again.</p>
        <div className={c.copy}>
          <code className={c.code} data-testid="obsidian-connect-code">{code}</code>
          <button type="button" className={c.btn} aria-label="Copy connect code" onClick={() => copy(code)}>
            <UIcon name={copied ? 'check' : 'copy'} size={14} gold={false} />{copied ? 'Copied' : 'Copy'}
          </button>
        </div>
        <p className={f.facts} role="status">{copied && 'Copied to your clipboard. '}Expires in {left ? `${Math.round(left / 60)} minutes` : 'a short time'}.</p>
      </FormWindow>
    )
  }

  return (
    <FormWindow title={`Connect ${label}`} onClose={close} problem={problem}
      foot={<><CancelButton disabled={busy} onClick={close} /><MainButton disabled={!agreed || busy} onClick={generate}>{busy ? 'Generating…' : 'Generate code'}</MainButton></>}>
      <ol className={c.points}>
        <li>
          Install the plugin <b>UCT Notebook Sync</b> from {label}&rsquo;s Community plugins. If it is not listed there yet,{' '}
          <a href={PLUGIN_URL} target="_blank" rel="noopener noreferrer" className={c.link}>download the latest release</a>{' '}
          and unzip it into your vault&rsquo;s <code>.obsidian/plugins/</code> folder.
        </li>
        <li>Keep {label} open, generate a code here and paste it into the plugin. The code works once and expires quickly.</li>
      </ol>
      <p className={c.words}>
        {attachments
          ? `Once connected, the ${label} plugin sends the markdown text of your notes, and the images and files your notes use, to your UCT Notebook. Nothing is ever written back to your vault.`
          : `Once connected, the ${label} plugin sends the markdown text of your notes, with each file’s path and the time of its last change, to your UCT Notebook. It does not upload attachments or images stored in your vault, and nothing is ever written back to your vault.`}
      </p>
      <label className={f.tick}>
        <input type="checkbox" checked={agreed} onChange={(e) => setAgreed(e.target.checked)} />
        <span className={f.tickWords}>I authorize UCT Intelligence to receive my {label} notes&rsquo; text once the plugin is connected.</span>
      </label>
    </FormWindow>
  )
}
