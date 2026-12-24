/**
 * Today panel: my rules (P4a Task 4).
 *
 * The Notebook's My rules block, read-only: the member's active rules with their version lines, and no edit
 * form. Editing a rule stays in the Notebook and Insights, where the change note and the rule history live.
 * A new rule can be written here (AddRule): the panel used to send a member with none to another page for it.
 *
 * The block reads the selected account itself (useMyRulesSources), so this panel hands it only its settings.
 * With no account it does not mount the block at all: the block's own line for that case ("Your rules show
 * here when one account is selected.") is the Notebook's wording, and Today says the R-P4-9 sentence.
 *
 * The block is loaded through the SAME `lazyLeaf` import the Notebook editor uses, so the chunk is shared.
 * ⛔ lazyLeaf, never lazyChunk: a second chunk failure under lazyChunk reloads the page, which on Today would
 * throw away whatever the member was in the middle of.
 */
import { Component, Suspense, useContext, useState } from 'react'
import TileCard from '../../../../../components/TileCard'
import { lazyLeaf } from '../../../lib/lazyChunk'
import useJournalRules from '../../../hooks/useJournalRules'
import { BoardPartContext } from '../../../lib/tabHotkey'
import styles from './panels.module.css'

// R-P4-9: shown while All Accounts is selected (the rules belong to an account). panels.test.jsx pins it.
// The checklist panel no longer says it: day notes belong to the member, so it shows on All Accounts.
const PICK_AN_ACCOUNT = 'Pick an account to see its rules.'

// The block's own boundary, declared here: NotebookTab.lazyViews.test.js (D-I2) requires a lazyLeaf's file to
// render a boundary around its Suspense, so that a chunk that cannot load costs the member this one line and
// not the route.
class Quiet extends Component {
  constructor(props) { super(props); this.state = { failed: false } }
  static getDerivedStateFromError() { return { failed: true } }
  render() { return this.state.failed ? this.props.fallback : this.props.children }
}

const MyRulesBlock = lazyLeaf(() => import('../../../components/notebook/blocks/MyRulesBlock'))

/** One object for every render: the block is handed its settings, and a new literal each time is a new prop each time. */
const ACTIVE_RULES = Object.freeze({ which: 'active' })

const NO_RULES = 'No rules yet. Write the first one you trade by.'
export const RULE_NOT_SAVED = 'The rule could not be saved. Try again in a moment.'
function AddRule({ accountId }) {
  const { create } = useJournalRules(accountId)
  const [label, setLabel] = useState('')
  const [busy, setBusy] = useState(false)
  const [said, setSaid] = useState('')
  const add = async (e) => {
    e.preventDefault()
    const text = label.trim()
    if (!text || busy) return
    setBusy(true)
    const saved = await create({ label: text, sourceType: 'manual' })
    setBusy(false)
    setSaid(saved ? '' : RULE_NOT_SAVED)
    if (saved) setLabel('')
  }
  return (
    <form className={styles.addRule} onSubmit={add}>
      <input type="text" value={label} maxLength={200} placeholder="Write a rule you trade by" aria-label="New rule" onChange={(e) => setLabel(e.target.value)} />
      <button type="submit" className="btn btn-ghost" disabled={busy || !label.trim()}>Add</button>
      <p role="status" className={styles.muted}>{said}</p>
    </form>
  )
}

export default function MyRulesPanel({ accountId }) {
  const onBoard = useContext(BoardPartContext)
  return (
    <TileCard title="My rules" icon="shield">
      {accountId ? (<>
        <Quiet fallback={<p className={styles.muted}>Your rules aren&apos;t available right now.</p>}>
          <Suspense fallback={<p className={styles.muted}>Loading your rules…</p>}>
            <MyRulesBlock params={ACTIVE_RULES} editable={false} emptyText={NO_RULES} plain={onBoard} />
          </Suspense>
        </Quiet>
        <AddRule accountId={accountId} />
      </>) : (
        <p className={styles.muted}>{PICK_AN_ACCOUNT}</p>
      )}
    </TileCard>
  )
}
