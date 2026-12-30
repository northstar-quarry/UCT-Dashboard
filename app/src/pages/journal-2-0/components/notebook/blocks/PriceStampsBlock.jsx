// The price stamps block (P2a Task 10, spec §P2 item 4): one switch, one param. While it is mounted,
// switched on, editable and the journal styles switch is on (S24), it holds the editor's price-stamp
// plugin (lib/blocks/priceStamps.js); unmounting, switching off or removing the block lets it go, and
// the plugin is unregistered when no stamps block holds it (fix round 1, review I-2 option E).
// ⛔ Holding the plugin is NOT free: registering or unregistering rebuilds every plugin view, and one of
// them dispatches from its constructor, so each costs exactly ONE meta-only transaction. Nothing it
// changes is in this effect's deps, so it cannot loop (H14); PriceStampsBlock.lifecycle.test.jsx rails
// that in a real EditorContent (one transaction each way, then nothing for 600 ms).
import { useEffect } from 'react'
import { journalStylesEnabled } from '../../../lib/journalStylesFlag'
import { attachPriceStamps } from '../../../lib/blocks/priceStamps'
import { BlockNeedsSwitch, BlockTick } from './blockStates'
import styles from './Blocks.module.css'

export default function PriceStampsBlock({ params, setParams, editable, editor }) {
  const on = params.on === 'yes'
  const switchOn = journalStylesEnabled()
  useEffect(() => (on && switchOn && editable && editor && !editor.isDestroyed ? attachPriceStamps(editor) : undefined),
    [editor, on, switchOn, editable])
  return (
    <div className={styles.empty}>
      <BlockTick checked={on} disabled={!editable || !switchOn} onChange={() => setParams({ on: on ? 'no' : 'yes' })}>
        Stamp prices as I write
      </BlockTick>
      {switchOn
        ? <p className={styles.muted}>Write $NVDA and press Enter: the price is added below the line a moment later, and stays as it was. Outside market hours it is the last close, with its date.</p>
        : <BlockNeedsSwitch what="Templates" />}
    </div>
  )
}
