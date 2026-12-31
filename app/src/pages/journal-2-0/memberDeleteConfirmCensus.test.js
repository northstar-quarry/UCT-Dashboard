// ⛔ MEMBER-DATA DELETES ASK FIRST — a census of every DELETE request a Journal component sends (lane M2, 2026-12-23).
//
// Why it exists: the Accounts tab's "Del" button sent `DELETE /api/j2/accounts/{id}` on the click, so an empty account
// vanished with no question asked (the account selector's long-press had the same defect, fixed in #6112). Each was
// found by reading one file. This rail reads them all: every `.jsx` under journal-2-0 that sends a DELETE request must
// be in LEDGER below, and say either
//   · `confirm`: the request runs only after a confirmation the member answers. `proof` names the confirmation in
//     that file (a dialog element, or the armed-row state of a two-step press) and must match it; or
//   · `notDeletion`: why it removes no member-authored record (a link revoked, a device disconnected, an undo of what
//     the member just did, a capture consumed after it was placed). Each reason is a sentence a reviewer can check.
// A new DELETE site fails here by file name until somebody decides which it is, and `sites` is the count in that file,
// so a second DELETE added beside a confirmed one is decided too. A ledger row whose file no longer sends one fails
// (a stale row would be a door left open for the next one).
//
// ⭐ AST, never grep (see rawErrorSurface.test.js): a DELETE is the string 'DELETE' as a `method:` value (directly or
// as a branch of `a ? b : 'DELETE'`) or as a call argument (`jsonFetch(url, 'DELETE')`, `call('DELETE')`). Comments and
// prose are not nodes, and `const REQUIRED = 'DELETE'` (DeleteAllModal's typed confirmation word) is not a request.
// ⚠️ Scope: the components (the files with click handlers). hooks/ and lib/ helpers that send a DELETE are reached
// through a component, so the component is where a confirmation belongs; they are not counted here.
import fs from 'node:fs'
import path from 'node:path'
import { describe, it, expect } from 'vitest'
import * as acorn from 'acorn'
import jsx from 'acorn-jsx'

const Parser = acorn.Parser.extend(jsx())
const ROOT = path.resolve(__dirname)
const SKIP_DIRS = new Set(['__fixtures__', '__tests__', 'node_modules'])

const LEDGER = {
  // The Delete account confirmation itself: its DELETE is the "Delete account" button's (AccountSelector's menu and
  // AccountsTab's only open it).
  'components/accounts/DeleteAccountModal.jsx': { sites: 1, confirm: [/onClick=\{doDelete\}/] },
  'components/notebook/NoteEditorPage.jsx': {
    sites: 3,
    // 4858: Move to Trash runs from ConfirmModal; 699: an inbox capture's Discard is a two-step press (confirmId).
    confirm: [/<ConfirmModal\b/, /if \(confirmId !== cap\.id\)/],
    // 1522 consumes inbox captures the member has just PLACED into the note, after the save that keeps them lands.
    alsoNotDeletion: 'placed inbox captures are consumed only after the save that persists them into the note',
  },
  // a position or an option strategy, from the open book or its own page: one request, asked about in one of two dialogs
  'hooks/usePositionActions.jsx': { sites: 1, confirm: [/<ConfirmModal\b[\s\S]*<ConfirmModal\b/, /onConfirm=\{\(\) => drop\(`\/api\/j2\/positions/, /onConfirm=\{\(\) => drop\(`\/api\/j2\/options/] },
  'tabs/TradeJournalTab.jsx': { sites: 1, confirm: [/<DeleteAllModal\b/] },
  // one closed trade, from its own page or from the window of an option trade
  'components/DeleteTrade.jsx': { sites: 1, confirm: [/<ConfirmModal\b/, /onConfirm=\{remove\}/] },
  'components/trade/TradeScreenshots.jsx': { sites: 1, confirm: [/pendingDelete/] },
  'components/PersonalApiCard.jsx': { sites: 1, confirm: [/<ConfirmModal\b/, /onConfirm=\{revoke\}/] },
  // Disconnect (and its opt-in "also delete imported trades") asks in ConfirmModal; it used window.confirm until
  // 2026-12-23, which the native shells cannot show.
  'components/BrokerConnectionsCard.jsx': { sites: 1, confirm: [/<ConfirmModal\b/, /onConfirm=\{disconnect\}/] },

  'components/analytics/TrackRecordShareCard.jsx': { sites: 1, notDeletion: 'turns off a public track-record link; the trades stay' },
  // Neither deletes anything the member wrote, and both ask: an address or a browser that stopped working does not come back.
  'components/BrowserCaptureCard.jsx': { sites: 1, confirm: [/<ConfirmModal\b/, /onConfirm=\{disconnect\}/] },
  'components/SharingCard.jsx': { sites: 2, confirm: [/<ConfirmModal\b/, /onConfirm=\{\(\) => \(share \? revokeShare\(share\) : revokePub\(page\)\)\}/] },
  'components/notebook/NoteSharePanel.jsx': { sites: 2, notDeletion: 'revokes a share link and unpublishes a page; the note stays' },
  'components/notebook/FirstRunSheet.jsx': { sites: 1, notDeletion: 'Undo of the starter pack the member installed a moment ago' },
  'components/notebook/HeroImagePicker.jsx': { sites: 1, notDeletion: "removes a note's cover image; the note and its text stay" },
  'components/notebook/ThesisSection.jsx': { sites: 1, notDeletion: 'unlinks a piece of evidence from a thesis; the evidence note stays' },
}

function sourceFiles(dir = ROOT, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name)) sourceFiles(p, out)
    } else if (/\.jsx$/.test(entry.name) && !/\.test\.jsx$/.test(entry.name)) {
      out.push(p)
    }
  }
  return out
}

function walk(node, fn, ancestors = []) {
  if (!node || typeof node.type !== 'string') return
  fn(node, ancestors)
  const next = [...ancestors, node]
  for (const key of Object.keys(node)) {
    if (key === 'type' || key === 'loc' || key === 'start' || key === 'end') continue
    const v = node[key]
    if (Array.isArray(v)) v.forEach((c) => walk(c, fn, next))
    else if (v && typeof v === 'object' && typeof v.type === 'string') walk(v, fn, next)
  }
}

const isMethodProp = (n) => n?.type === 'Property' && !n.computed && (n.key?.name ?? n.key?.value) === 'method'

/** Line numbers of the DELETE requests in `code`. */
function deleteSites(code) {
  const ast = Parser.parse(code, { ecmaVersion: 'latest', sourceType: 'module', locations: true })
  const lines = []
  walk(ast, (n, anc) => {
    if (n.type !== 'Literal' || n.value !== 'DELETE') return
    const parent = anc[anc.length - 1]
    const grand = anc[anc.length - 2]
    const asMethod = (isMethodProp(parent) && parent.value === n)
      || (parent?.type === 'ConditionalExpression' && parent.test !== n && isMethodProp(grand))
    const asArg = parent?.type === 'CallExpression' && parent.arguments.includes(n)
    if (asMethod || asArg) lines.push(n.loc.start.line)
  })
  return lines
}

const rel = (p) => path.relative(ROOT, p).split(path.sep).join('/')
const FOUND = Object.fromEntries(sourceFiles().map((p) => [rel(p), deleteSites(fs.readFileSync(p, 'utf8'))]).filter(([, l]) => l.length))

describe('member-data DELETE census (journal-2-0 components)', () => {
  it('the detector fires on each request shape, and not on a typed confirmation word or prose', () => {
    expect(deleteSites("fetch(u, { method: 'DELETE' })")).toEqual([1])
    expect(deleteSites("fetch(u, { method: on ? 'POST' : 'DELETE' })")).toEqual([1])
    expect(deleteSites("jsonFetch(u, 'DELETE')\ncall('DELETE')")).toEqual([1, 2])
    expect(deleteSites("const REQUIRED = 'DELETE'\n// method: 'DELETE'\nconst o = { confirm: 'DELETE' }")).toEqual([])
  })

  it('every component that sends a DELETE is in the ledger, with its count', () => {
    const unlisted = Object.keys(FOUND).filter((f) => !LEDGER[f])
    expect(unlisted, 'a new DELETE: route it through a confirmation (ConfirmModal / DeleteAccountModal) or record why it deletes nothing the member wrote').toEqual([])
    const miscounted = Object.entries(FOUND)
      .filter(([f, l]) => LEDGER[f].sites !== l.length)
      .map(([f, l]) => `${f}: ledger ${LEDGER[f].sites}, found ${l.length} (lines ${l.join(', ')})`)
    expect(miscounted).toEqual([])
  })

  it('no ledger row is stale, and every row says confirm or why it deletes nothing', () => {
    expect(Object.keys(LEDGER).filter((f) => !FOUND[f])).toEqual([])
    for (const [f, row] of Object.entries(LEDGER)) {
      expect(Boolean(row.confirm) !== Boolean(row.notDeletion), f).toBe(true)
    }
  })

  it("each confirm row's confirmation is really in its file", () => {
    const missing = Object.entries(LEDGER)
      .filter(([, row]) => row.confirm)
      .filter(([f, row]) => { const src = fs.readFileSync(path.join(ROOT, f), 'utf8'); return !row.confirm.every((re) => re.test(src)) })
      .map(([f]) => f)
    expect(missing).toEqual([])
  })

  it('no confirmation is a native window.confirm (the phone shells cannot show one): it is an in-page dialog', () => {
    const native = Object.entries(LEDGER)
      .filter(([f, row]) => row.confirm && (row.confirm.some((re) => /window/.test(re.source))
        || /window\.confirm\(/.test(fs.readFileSync(path.join(ROOT, f), 'utf8'))))
      .map(([f]) => f)
    expect(native).toEqual([])
  })

  it("the Accounts tab sends no DELETE of its own: Del opens the Delete Account confirmation", () => {
    const src = fs.readFileSync(path.join(ROOT, 'tabs/AccountsTab.jsx'), 'utf8')
    expect(deleteSites(src)).toEqual([])
    expect(src).toMatch(/<DeleteAccountModal\b/)
    expect(src).toMatch(/onDelete=\{\(\) => setDeleteTarget\(a\)\}/)
    expect(src).toMatch(/label: 'Delete account'[^}]*run: onDelete \}/)
  })
})
