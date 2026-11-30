// M1 PR4 readers · AUDIT 11-29: the null-snapshot census. The verifier lets a kind's own landed() decide when the target is GONE
// after its commit (a deleted list) — so landed(null, patch) must be FALSE for every patch shape that is not a declared delete,
// for every kind whose landed() the verifier trusts. DECLARED names every kind the registry has:
//   [keys]     a kind with a reader whose landed() is trusted: the patch keys that are DELETE shapes (today: watchlist deleteList)
//   'untrusted' a kind with a reader whose landed() is always true (trivialLanded): the verifier never trusts it
//   'unread'   a kind with no reader: the verifier never re-reads it ("done (not verified)")
// A kind the registry has and DECLARED does not fails the census until it declares itself. The patches checked are the ones the
// generated real rows LAND (captured at commitPlan's onLanded) plus each trusted kind's own patch shapes.
// MUTANT (in the test): watchlist.landed returning true on a null snapshot for a RENAME patch must fail the census.
import { it, expect, vi, afterEach, beforeEach } from 'vitest'
import { cleanup } from '@testing-library/react'
import { registerCatalog, kindsFor } from '../qa/capabilityRegression/testing/registry'
import { pinClock } from '../qa/capabilityRegression/testing/clock'
import { mountCase, BOARDS } from '../qa/capabilityRegression/testing/harness'
import { allCapabilityNames, getCapability, getTargetKind } from '../capabilities'
import * as drawingsStore from '../../components/chart/drawingsStore'
import { _setLedgerTestMode } from './flag'
import { _resetLedger, registerVerifier } from './ledger'
import { VERIFIER, _resetVerify } from './verify'
import { READERS } from './verifyReaders'

pinClock()
vi.mock('../../pages/journal-2-0/components/VoiceInputButton', () => ({ default: () => null }))
await registerCatalog()
beforeEach(() => { _resetLedger(); _resetVerify(); _setLedgerTestMode('shadow') })
afterEach(() => { registerVerifier(VERIFIER); _setLedgerTestMode(null); vi.restoreAllMocks(); cleanup() })

const TRUSTED = { chart: [], board: [], workspace: [], drawing: [], watchlist: ['deleteList'] }
const UNREAD = ['about', 'alert', 'alertLibrary', 'app', 'breadth', 'breadthPage', 'calendar', 'chartTemplates', 'coach', 'comparePanel',
  'definitionLibrary', 'digest', 'drawingBoards', 'flaggedList', 'gridCell', 'guide', 'indicatorAlert', 'indicatorAlertLibrary', 'indicatorTemplates',
  'indicators', 'journal', 'layoutDock', 'layouts', 'listView', 'market', 'multiChart', 'newsLibrary', 'periodSort', 'playbook',
  'recentlyDeleted', 'savedScreens', 'screener', 'screenerPage', 'settings', 'terminalBoard', 'watchlistLibrary']
const DECLARED = { ...TRUSTED, indicatorEdits: 'untrusted', indicatorDrafts: 'untrusted', ...Object.fromEntries(UNREAD.map(k => [k, 'unread'])) }

// each trusted kind's own patch shapes (the keys its patch() / undoPatch() write), beside what the real rows land
const SHAPES = {
  chart: [{ tf: 'W' }, { symbol: 'TSLA' }, { settings: {} }, { goto: 1 }, { replay: null }, { watermarkPos: null }, { volPanePref: null }, { favoriteTools: [] }, { dock: null }, { openSettings: true }],
  board: [{ remove: ['x'] }, { restore: [{ id: 'x' }] }, { set: { x: { x: 1 } } }, { add: [{ type: 'chart' }] }, { layoutTheme: 'x' }, { doors: {} }, { itemOps: [] }],
  workspace: [{ add: [{ type: 'chart' }], beforeIds: [] }, { remove: ['x'] }],
  drawing: [{ add: [], remove: [], update: [] }, { remove: [{ id: 'x' }] }, { update: [{ id: 'x', set: {} }] }],
  watchlist: [{ add: ['X'] }, { remove: [{ id: '1', sym: 'X' }] }, { rename: { to: 'X' } }, { reorder: ['1'] }, { notes: [{ id: '1', to: 'n' }] }, { undoRename: 'X' }, { deleteList: true, name: 'X' }],
}
const isDelete = (kind, p) => (TRUSTED[kind] || []).some(k => p && p[k])

/** The census's problems for `landedOf(kind)` (the kind's landed, or a mutant) over these patches. */
function censusProblems(registered, patches, landedOf = (k) => getTargetKind(k)?.landed, readers = READERS) {
  const out = []
  for (const k of registered) if (!Object.hasOwn(DECLARED, k)) out.push(`${k}: not declared (declare its delete shapes, or 'untrusted' / 'unread')`)
  for (const [k, d] of Object.entries(DECLARED)) {
    if (!registered.includes(k)) continue
    if (d === 'unread' && readers[k]) out.push(`${k}: declared unread but has a reader`)
    if (d === 'untrusted' && !readers[k]?.trivialLanded) out.push(`${k}: declared untrusted but its reader is not trivialLanded`)
    if (Array.isArray(d) && (!readers[k] || readers[k].trivialLanded)) out.push(`${k}: declared trusted but has no trusted reader`)
  }
  for (const { kind, patch } of patches) {
    if (!Array.isArray(DECLARED[kind])) continue
    let got
    try { got = !!landedOf(kind)(null, patch) } catch { got = false }
    const want = isDelete(kind, patch)
    if (got !== want) out.push(`${kind}: landed(null, {${Object.keys(patch || {}).join(',')}}) is ${got}, must be ${want}`)
  }
  return out
}

const registeredKinds = () => [...new Set(allCapabilityNames().map(n => getCapability(n)?.target).filter(Boolean))].filter(k => getTargetKind(k)).sort()

// the generated real rows (clean) of every trusted kind, their LANDED patches captured at commitPlan's onLanded
const chart = (id, x, w) => ({ id, type: 'chart', x, y: 0, w, h: 20, color: 'N', opts: {} })
BOARDS.M1C_HALF = () => [[chart('c1', 0, 12)], { 'N:c1': 'NVDA' }]
const plan = (ops) => () => ({ disposition: 'apply', reply: '', question: null, unsupported_category: null, ops })
const drawingPlan = (body) => ({ disposition: 'apply', reply: '', question: null, unsupported_category: null,
  ops: [{ action: 'drawing.addLevel', target: body.context?.drawings?.[0]?.ref, args: { price: 200, color: null, style: null } }] })
const watchDelete = (body) => ({ disposition: 'apply', reply: '', question: null, unsupported_category: null,
  ops: [{ action: 'watchlist.delete', target: body.context?.watchlists?.[1]?.ref, args: {} }] })
const ROWS = [
  { board: 'ONE', say: 'weekly' }, { board: 'ONE', say: 'switch to TSLA' }, { board: 'ONE', say: 'make it a line chart' },
  { board: 'M1C_HALF', say: 'open a new chart of AMD' },
  { board: 'TWO', say: 'swap the two charts', model: plan([{ action: 'board.swap', target: 'board', args: { a: 'c1', b: 'c2' } }]) },
  { board: 'TWO', say: 'close the right chart', model: plan([{ action: 'widget.remove', target: 'board', args: { widget: 'c2' } }]) },
  { board: 'DRAW', say: 'draw a horizontal line at 200', model: drawingPlan },
  { board: 'WATCH', say: 'add AMD to Momentum' }, { board: 'WATCH', say: 'rename my Momentum list to Leaders', model: (body) => plan([{ action: 'watchlist.rename', target: body.context?.watchlists?.[0]?.ref, args: { name: 'Leaders' } }])(body), apply: true },
  { board: 'WATCH', say: 'delete my Earnings watchlist', model: watchDelete, apply: true },
]

it('landed(null, patch) is FALSE for every non-delete patch shape of every trusted kind, TRUE only for declared deletes; every kind declared; and the rename mutant fails it', async () => {
  const captured = []
  registerVerifier({ ...VERIFIER, commitHooks: (row, self) => {
    const h = VERIFIER.commitHooks(row, self)
    return h && { ...h, onLanded: (item) => { captured.push({ kind: item.kind, patch: item.patch }); return h.onLanded(item) } }
  } })
  for (const r of ROWS) {
    drawingsStore.clearAll('NVDA')
    const m = mountCase(r.board, { kinds: kindsFor({}) })
    if (r.model) m.p.st.envelopes.push(r.model)
    await m.say(r.say)
    await m.p.idle()
    if (r.apply) {
      const { screen, fireEvent } = await import('@testing-library/react')
      const b = screen.queryAllByRole('button', { name: 'Apply' }).at(-1)
      if (b) { fireEvent.click(b); await m.p.idle() }
    }
    cleanup()
  }
  const landed = captured.filter(x => x.patch && typeof x.patch === 'object')
  const patches = [...landed, ...Object.entries(SHAPES).flatMap(([kind, ps]) => ps.map(patch => ({ kind, patch })))]
  const registered = registeredKinds()
  console.log('CENSUS kinds', registered.length, 'landed', JSON.stringify([...new Set(landed.map(x => `${x.kind}:${Object.keys(x.patch).sort().join('+')}`))]))
  // coverage: every trusted kind landed a real (generated-row) patch; the declared delete shape landed for real too
  for (const k of Object.keys(TRUSTED)) expect(landed.some(x => x.kind === k), `${k}: a generated row landed a patch`).toBe(true)
  expect(landed.some(x => x.kind === 'watchlist' && x.patch.deleteList), 'the declared delete shape landed for real').toBe(true)
  // the census itself
  expect(censusProblems(registered, patches)).toEqual([])
  // a kind the registry has and DECLARED does not → fails until it declares
  expect(censusProblems([...registered, 'brandNewKind'], patches)).toEqual(['brandNewKind: not declared (declare its delete shapes, or \'untrusted\' / \'unread\')'])
  // CONTROL (AUDIT 11-29, the terminalBoard UNREAD declaration): the unread rule only runs for a REGISTERED kind, so
  // terminalBoard must be registered here; give it a reader while it is still declared unread -> exactly that one problem
  expect(registered.includes('terminalBoard'), 'terminalBoard is a registered kind (else the unread rule never runs for it)').toBe(true)
  expect(READERS.terminalBoard, 'terminalBoard has no reader today (it is declared unread)').toBeUndefined()
  expect(censusProblems(registered, patches, undefined, { ...READERS, terminalBoard: { read: () => null } }))
    .toEqual(['terminalBoard: declared unread but has a reader'])
  // MUTANT: watchlist.landed true on a null snapshot for a rename patch → fails
  const orig = getTargetKind('watchlist').landed
  const mutant = (k) => (k === 'watchlist' ? (snap, p) => ((!snap && p?.rename) ? true : orig(snap, p)) : getTargetKind(k).landed)
  expect(censusProblems(registered, patches, mutant).some(x => x.startsWith('watchlist: landed(null, {rename'))).toBe(true)
}, 120000)
