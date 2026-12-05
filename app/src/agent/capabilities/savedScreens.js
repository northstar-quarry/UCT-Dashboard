// ── SAVED SCREENS: the member's own saved Screener screens ────────────────────────────
//
// The same routes the Screener's "Screener ▾" menu and "Save as scan" button use
// (api/routers/screener.py — paid, owner-scoped in SQL):
//   POST   /api/screener/saved-screens          {name, spec}      create
//   PUT    /api/screener/saved-screens/{id}     {name}            rename
//   PUT    /api/screener/saved-screens/{id}     {spec}            replace the definition (screener.saveAs over)
//   DELETE /api/screener/saved-screens/{id}                       delete (hard)
// The spec saved is exactly the wire spec the Agent's last screen RAN with
// ({filters, sort, rank?, logic?}) — the Screener's own stored shape — or, for a copy, the
// source screen's stored spec, unchanged (view/columns/rank/logic included; see `storable`).
// Nothing is re-parsed or rebuilt.
//
// ⛔ The server checks nothing about names (no uniqueness, no length) and has no revision:
// the Agent re-reads the list right before every write and refuses a name you already use,
// a screen that changed or vanished since the plan, and anything not yours (UCT's starter
// screens are read-only).
//
// EDITING a screen (screener.saveAs with `over`) is the member's own request to change THAT screen: the screen is run first
// with their changes (screener.run base = it, plus conditions, remove, an order), and the screen that RAN is saved over it
// (screener.savedSpecFrom: its conditions, order, rank and group; every other stored key kept). No new action: the change
// rides on the two the planner already has, so no routing group grows.
// The server has no revision and the last write wins, so the edit is compare-and-set on the client: the definition read
// for the plan must still be the stored one right before the PUT (else refused, nothing written), the PUT carries ONLY
// {spec} (never the name or publication), and Undo PUTs the exact previous definition back under the same check.

import { registerCapability, registerTargetKind, registerContextProvider } from '../capabilities'
import { loadSaved, savedScreensNow, lastScreenNow, screenerExpressible, savedSpecFrom, editWords } from './screener'
import { offeredStarters } from '../../pages/screener/focus/screenGroups'
import { createWithReadBack } from './savedScreenWrite'
import { screenFailedThisTurn, specWordsOf } from './screener'   // SC-5 (a line of its own: #3786 edits the one above)

const ROUTE = '/api/screener/saved-screens'
const MAX_NAME = 80
const norm = (s) => String(s || '').toLowerCase().replace(/[“”"'`‘’]/g, '').replace(/\s+/g, ' ').trim()
const quote = (n) => `“${n}”`
const req = (u, o) => fetch(u, { credentials: 'include', ...o })
async function json(r, what) {
  if (!r.ok) {
    const b = await r.json().catch(() => ({}))
    throw new Error(r.status === 402 ? 'saved screens need a paid plan' : (typeof b.detail === 'string' ? b.detail : `${what} failed (${r.status})`))
  }
  return r.json()
}
// one definition, one text: key order never makes two equal definitions differ (the compare-and-set and the read-back)
export const canonSpec = (v) => JSON.stringify(v ?? null, (_k, x) => (x && typeof x === 'object' && !Array.isArray(x) ? Object.fromEntries(Object.keys(x).sort().map(k => [k, x[k]])) : x))
// A sentence the member reads as it is (runtime: `complete` → said once, never wrapped in "failed (…)").
const said = (message, extra = {}) => Object.assign(new Error(message), { complete: true }, extra)
export const STALE_EDIT = (name) => `${quote(name)} changed since I proposed this, so I saved nothing. Ask me again and I'll start from how it is now.`
export const NOT_AS_PROPOSED = (name) => `${quote(name)} didn't save as proposed: the Screener now holds a different definition than the one I sent, so I won't offer Undo for it. Open it in the Screener to check it.`
export const UNDO_STALE = (name) => `${quote(name)} changed after I saved it, so Undo won't overwrite it. Nothing was undone.`
// ⛔ A WRITE THAT MAY HAVE LANDED is never "nothing changed". `unreverted` (no compensation, no Undo offered) when the
// read-back can't say what is stored; it WAS written when the PUT was answered OK and only the read-back failed.
export const MAYBE_WRITTEN = (name, undo) => `${quote(name)} may or may not have been ${undo ? 'restored' : 'saved'} — UCT didn't confirm the change. Open it in the Screener to check.`
export const MAYBE_RENAMED = (from, to) => `${quote(from)} may or may not have been renamed to ${quote(to)} — UCT didn't confirm the change. Open your screens in the Screener to check.`
export const UNCONFIRMED =(name, undo) => `${quote(name)} was ${undo ? 'restored' : 'saved'}, but I couldn't read it back to confirm it. Open it in the Screener to check.`
// AUDIT-2 (#3786): WHICH PUT answers may come after the write. The route (api/routers/screener.py screener_saved_update)
// runs saved_screens.update(), which COMMITS (saved_screens.py :115) and only then runs get() and _version() (:116-117):
//   * no answer (fetch rejects: a timeout, the network) and any 5xx (the app's 500, the edge's 502/503/504) can come
//     after the commit;
//   * 404 is raised when update() returns None — before the commit (:102-104, no such row) OR after it (:116, the row
//     gone between the UPDATE and the get) — so it is read back too;
//   * every other 4xx (401/402 from require_paid, 422 from the body) is answered BEFORE the handler runs: nothing was
//     written, a clean refusal, never read back. (The route raises no 400 or 409 of its own.)
// A PUT is NEVER retried: one PUT, then the read-back says what is true.
const mayHaveWritten = (r) => !r || r.status >= 500 || r.status === 404
/** After a PUT that may have written: read the list back → 'new' | 'old' | null (neither, or the read failed). */
async function readBackAfter(isNew, isOld) {
  let back
  try { back = await loadSaved({ force: true }) } catch { return null }
  const rows = back?.saved || []
  return isNew(rows) ? 'new' : isOld(rows) ? 'old' : null
}
// nothing was written: the route's own refusal when it answered, else that UCT did not answer (the runtime adds the tail)
const notWritten = async (r, what) => { if (r) await json(r, what); throw new Error(`${what} failed (UCT didn't answer, and nothing changed)`) }

// ── REPLACING A SAVED SCREEN'S DEFINITION (screener.saveAs over, and its Undo) ──
// AUDIT-1 ruling 2026-12-03: client compare-and-set. The server's list is re-read and that read is the LAST server call
// before the PUT: nothing else is awaited between them, so the window is the one round trip. The compared fingerprint is
// the WHOLE stored spec (canonSpec), never the name alone. After the PUT the list is read back and the stored spec must
// be exactly the one sent; otherwise the member is told it did not land as proposed (`unreverted`: the write stays,
// no Undo is offered for it).
// ⛔ FOLLOW-UP (PRODUCT-HANDOFFS.md §6): when the saved-screens route takes a revision (a revision column / If-Match,
// 409 on stale), THIS is where the Agent switches: send the revision read here with the PUT and treat a 409 as
// STALE_EDIT, instead of comparing the re-read spec. It is a hard precondition before `over` is exposed to members.
async function replaceDefinition(patch) {
  const fresh = await loadSaved({ force: true })                  // the server's list, never the cache — the LAST read before the PUT
  const cur = (fresh?.saved || []).find(x => String(x.id) === String(patch.id))
  if (!cur) throw said(`${quote(patch.fromName || 'That screen')} is gone, so I saved nothing.`)
  // (an Undo: the screen must still hold exactly what the Agent wrote — else it is never overwritten)
  if (cur.name !== patch.fromName || canonSpec(cur.spec) !== canonSpec(patch.fromSpec)) throw said(patch.undo ? UNDO_STALE(patch.fromName) : STALE_EDIT(patch.fromName))
  // a PUT that may have written (no answer, a 5xx, a 404: see mayHaveWritten) is read back: the definition sent → done, as
  // a success (an Undo then offers nothing further: its success carries no new Undo); the one it replaced → nothing
  // written; anything else, or the read failing → "may or may not", never "nothing written". Other 4xx: a clean refusal.
  let r = null
  try { r = await req(`${ROUTE}/${encodeURIComponent(String(cur.id))}`, send('PUT', { spec: patch.respec })) } catch { r = null }
  if (!r || !r.ok) {
    if (!mayHaveWritten(r)) await json(r, 'Saving the screen')
    const row = (rows) => rows.find(x => String(x.id) === String(patch.id))
    const was = await readBackAfter(rows => canonSpec(row(rows)?.spec) === canonSpec(patch.respec), rows => !!row(rows) && canonSpec(row(rows).spec) === canonSpec(patch.fromSpec))
    if (was === 'new') return true
    if (was === 'old') await notWritten(r, 'Saving the screen')
    throw said(MAYBE_WRITTEN(patch.fromName, patch.undo), { unreverted: true })
  }
  // READ BACK: the stored definition must be exactly the one sent (the PUT landed: a failed read is never "nothing changed")
  let back
  try { back = await loadSaved({ force: true }) } catch { throw said(UNCONFIRMED(patch.fromName, patch.undo), { unreverted: true }) }
  const now = (back?.saved || []).find(x => String(x.id) === String(patch.id))
  if (!now || canonSpec(now.spec) !== canonSpec(patch.respec)) throw said(NOT_AS_PROPOSED(patch.fromName), { unreverted: true })
  return true
}
const send = (method, body) => ({ method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

function snap() {
  const lib = savedScreensNow()
  return {
    ref: 'screens', label: 'Saved screens', loaded: !!lib,
    mine: (lib?.saved || []).map(s => ({ id: String(s.id), name: s.name, spec: s.spec })),
    // a hidden starter stays findable by id (findAny); the count the model is told is the offered ones
    starters: (lib?.starters || []).map(s => ({ id: String(s.id), name: s.name, spec: s.spec, ...(s.hidden ? { hidden: true } : {}) })),
    last: lastScreenNow()?.spec || null,
    // the member's saved screen the last screen was built from (screener.run base, or that screen run as it is)
    lastFrom: lastScreenNow()?.from != null ? String(lastScreenNow().from) : null,
  }
}
const findAny = (st, id) => st.mine.find(s => s.id === String(id)) || st.starters.find(s => s.id === String(id)) || null
const findMine = (st, id) => st.mine.find(s => s.id === String(id)) || null

function nameProblem(st, name, exceptId = null) {
  const n = String(name || '').trim()
  if (!n) return 'A saved screen needs a name.'
  if (n.length > MAX_NAME) return `Screen names can be at most ${MAX_NAME} characters.`
  const clash = st.mine.find(s => s.id !== exceptId && norm(s.name) === norm(n))
  if (clash) return `You already have a saved screen named ${quote(clash.name)} — I won't overwrite it. Pick another name.`
  return null
}
const oneAtATime = (st) => (st.op ? 'One saved-screen change at a time — ask for the next one after this.' : null)
// Exactly the shape the Screener itself stores — `useScreenSpec`'s `baseSpec`
// ({filters, sort, view, columns?, rank?, logic?}; pages/screener/shell/useScreenSpec.js), the
// object SaveScanButton / ScreensManager hand to `create`. Every key the source carries is
// kept (rank and logic change WHICH stocks match and in what order — dropping them made a
// copy a different screen); only paging, which never belongs in a saved screen, is left out.
export const SAVED_SPEC_KEYS = ['filters', 'sort', 'view', 'columns', 'rank', 'logic']
export const storable = (spec) => {
  const out = { filters: Array.isArray(spec?.filters) ? spec.filters : [] }
  for (const k of SAVED_SPEC_KEYS.slice(1)) if (spec?.[k] != null) out[k] = spec[k]
  return out
}

export const savedScreensKind = {
  name: 'savedScreens',
  boardScoped: false,
  selfDescribing: true,
  list: () => [snap()],
  read: (host, ref) => (ref === 'screens' ? snap() : null),
  stateOf: (s) => ({ ...s, op: null }),
  patch: (before, after) => after.op || null,
  async commit(host, ref, patch) {
    if (patch.respec) return replaceDefinition(patch)
    const fresh = await loadSaved({ force: true })                  // the server's list, never the cache
    const mine = (fresh?.saved || []).map(s => ({ id: String(s.id), name: s.name, spec: s.spec }))
    const taken = (n, except = null) => mine.some(s => s.id !== except && norm(s.name) === norm(n))
    if (patch.create) {
      if (taken(patch.create.name)) throw new Error(`you already have a saved screen named ${quote(patch.create.name)}`)
      // SC-5: POSTed, then READ BACK: the new row must hold exactly the definition sent (savedScreenWrite.js)
      const id = await createWithReadBack(patch.create)
      return { created: { [`#${patch.create.name}`]: id } }
    }
    const cur = mine.find(s => s.id === String(patch.id))
    if (!cur) throw new Error(`${quote(patch.fromName || 'that screen')} is already gone`)
    if (cur.name !== patch.fromName) throw new Error('that screen changed since I read it — ask again')
    if (patch.rename) {
      if (taken(patch.rename, cur.id)) throw new Error(`you already have a saved screen named ${quote(patch.rename)}`)
      let r = null
      try { r = await req(`${ROUTE}/${encodeURIComponent(cur.id)}`, send('PUT', { name: patch.rename })) } catch { r = null }
      if (!r || !r.ok) {
        // AUDIT-2: as for a definition (mayHaveWritten): the new name there and the old one gone → renamed, as a success;
        // the old name still on it → nothing written; anything else, or the read failing → "may or may not"
        if (!mayHaveWritten(r)) await json(r, 'Renaming the screen')
        const row = (rows) => rows.find(x => String(x.id) === cur.id)
        const was = await readBackAfter(rows => row(rows)?.name === patch.rename && !rows.some(x => x.name === cur.name), rows => row(rows)?.name === cur.name)
        if (was === 'old') await notWritten(r, 'Renaming the screen')
        if (was !== 'new') throw said(MAYBE_RENAMED(cur.name, patch.rename), { unreverted: true })
      } else await r.json().catch(() => null)
    } else if (patch.remove) {
      await json(await req(`${ROUTE}/${encodeURIComponent(cur.id)}`, { method: 'DELETE' }), 'Deleting the screen')
    }
    await loadSaved({ force: true })
    return true
  },
  landed(s, patch) {
    if (!s) return false
    if (patch.create) return s.mine.some(x => x.name === patch.create.name)
    if (patch.respec) return canonSpec(s.mine.find(x => x.id === String(patch.id))?.spec) === canonSpec(patch.respec)
    if (patch.rename) return s.mine.find(x => x.id === String(patch.id))?.name === patch.rename
    if (patch.remove) return !s.mine.some(x => x.id === String(patch.id))
    return false
  },
  // Undo: a rename renames back; an edit puts the exact previous definition back; a new screen (save-as / copy) is
  // deleted again. A delete has none.
  undoPatch(item) {
    const p = item.patch || {}
    if (p.respec) return { id: p.id, fromName: p.fromName, fromSpec: p.respec, respec: p.fromSpec, undo: true }
    if (p.rename) return { id: p.id, fromName: p.rename, rename: p.fromName }
    if (p.create) {
      const id = Object.values(item.created || {})[0]
      return id ? { id, fromName: p.create.name, remove: true } : null
    }
    return null
  },
  fingerprint: (s) => JSON.stringify(s.mine.map(x => [x.id, x.name])),
  changedReason: (item) => (item.patch?.respec ? UNDO_STALE(item.patch.fromName) : null),
  // ⛔ APPROVAL BINDING: the material state of a saved-screen change includes the screen it would save
  // (the LAST screen run here) and each saved screen's definition — not only names.
  approvalState: (s) => [s.mine.map(x => [x.id, x.name, x.spec ?? null]), s.last ?? null],
  // re-read from the server before "do it" re-plans (another tab may have renamed or deleted one)
  async refreshForApproval() {
    try { await loadSaved({ force: true }); return { ok: true } } catch { return { ok: false, what: 'your saved screens' } }
  },
  fingerprintFor(host, s, item) {
    const p = item.patch || {}
    const id = p.create ? Object.values(item.created || {})[0] : p.id
    const row = s.mine.find(x => x.id === String(id))
    // an edit's Undo is offered only while the screen still holds what the edit wrote (its definition, not only its name)
    return p.respec ? JSON.stringify([row?.name ?? null, canonSpec(row?.spec)]) : JSON.stringify(row?.name ?? null)
  },
}

let registered = false
export function registerSavedScreenCapabilities() {
  if (registered) return
  registered = true
  registerTargetKind(savedScreensKind)
  registerContextProvider({
    key: 'savedScreenLibrary',
    refreshGroup: 'screener',
    // A failed refresh is caught once, by refreshContextProviders (capabilities.js).
    refresh: () => loadSaved({ force: true }),
    build: (host, refFor) => {
      const s = snap()
      return [{
        ref: refFor('savedScreens', 'screens'), label: 'Saved screens (save, rename, copy, delete here)',
        ...(s.loaded ? { yours: s.mine.slice(0, 40).map(x => ({ id: x.id, name: x.name })), starters: offeredStarters(s.starters).length } : { status: 'loading' }),
        lastScreenHere: s.last ? `${(s.last.filters || []).length} filter${(s.last.filters || []).length === 1 ? '' : 's'}` : null,
      }]
    },
  })

  const common = { surfaces: ['charts', 'screener'], target: 'savedScreens', exclusive: true, exclusiveReason: 'Do the saved-screen change on its own, then ask for anything else.' }

  registerCapability({
    ...common,
    name: 'screener.saveAs',
    risk: 'confirm',
    createsResource: true,
    summary: 'Save the LAST screen run here (its exact filters, sort, ranking and logic) as a new saved screen in the member\'s Screener — '
      + 'or, with over, as the new definition of one of the member\'s OWN saved screens (its name, view and columns stay; Undo puts the old definition back).',
    hints: 'target = the ref of the savedScreenLibrary entry. It saves the last screen run here — one run earlier in this conversation, or earlier in this same request. '
      + 'New screen: name = the name as given, over = null. To run a NEW screen and save it in one request: the screen first, then this — it saves that screen. '
      + 'CHANGING one of their saved screens ("add / remove / tighten … in my X scan", "sort my X scan by …"): screener.run with base = its id and the changes first, '
      + 'then this with over = that id and name = null. Only when they ask to change the saved screen itself; never over a screen they did not name. '
      + 'screener.run remove = field keys whose conditions to take OUT of the screen it starts from (base, or the last screen on refine), else null; a re-stated field is replaced, not removed.',
    args: { type: 'object', properties: { name: { type: ['string', 'null'] }, over: { type: ['string', 'null'] } }, required: ['name', 'over'], additionalProperties: false },
    // `over` was added to an existing capability: a plan written without it is a new screen, exactly as before; a plan
    // that saves over a screen and leaves the name out reads it as null (the name stays the screen's)
    absentAsNull: ['name', 'over'],
    check(st, { name, over }) {
      if (!st.loaded) return "I couldn't read your saved screens, so I won't save — try again in a moment."
      if (!st.last) return 'Run a screen here first (e.g. “find stocks with ADR above 5%”), then ask me to save it.'
      // ⛔ SC-5: a screen this request tried to run did NOT run (refused, a question asked back): the last screen is an
      // EARLIER one, and saving it under the new name would be a silent wrong write
      if (screenFailedThisTurn()) return "The screen in this request didn't run, so I won't save the earlier one under that name. Once the screen runs, ask me to save it."
      // ⛔ never a saved screen BROADER than the one shown: the Screener page can't hold a
      // latest-session condition yet (docs/agent/PHASE2.md, Screener parity handoff)
      if (!screenerExpressible(st.last)) return 'That screen uses the latest session’s dollar volume or close, which a saved Screener screen can’t hold yet — saving it would drop that condition. Put the results in a watchlist instead (“make a watchlist of them”).'
      if (over != null && String(over).trim() !== '') {
        const s = findMine(st, over)
        if (!s) {
          const other = findAny(st, over)
          return other ? `UCT's starter screens can't be changed — I can save this as a new screen of your own instead (give it a name), and ${quote(other.name)} stays as it is.` : "That screen isn't in your saved screens."
        }
        // replacing a definition keeps the name: a rename is its own change
        // ⛔ only a screen made FROM that screen is ever saved over it: never an unrelated or older last screen (a run that
        // failed this turn leaves the previous one standing)
        if (st.lastFrom !== s.id) return `The last screen I ran wasn't built from ${quote(s.name)}, so I won't save it over that screen. Ask me to change ${quote(s.name)} again (I'll run it with your changes first), or save this as a new screen.`
        if (name != null && String(name).trim() !== '' && norm(name) !== norm(s.name)) return `Saving over ${quote(s.name)} keeps its name, so I changed nothing — ask me to save over it, then to rename it.`
        return oneAtATime(st)
      }
      return oneAtATime(st) || nameProblem(st, name)
    },
    apply(st, { name, over }) {
      if (over != null && String(over).trim() !== '') {
        const s = findMine(st, over)
        const { spec, changes } = savedSpecFrom(s.spec, storable(st.last))
        if (canonSpec(spec) === canonSpec(s.spec)) return st
        return { ...st, op: { id: s.id, fromName: s.name, fromSpec: s.spec, respec: spec, words: editWords(changes) } }
      }
      return { ...st, op: { create: { name: String(name).trim(), spec: storable(st.last), from: 'last' } } }
    },
    noop: () => 'That screen already has exactly this definition',
    // SC-5: the card names the definition it will store, in the Screener's own words (never only a count)
    describe: (b, a) => (a.op?.respec ? `Changed your saved screen ${quote(a.op.fromName)}: ${a.op.words || 'its definition'}`
      : a.op?.create ? `Saved the last screen (${(a.op.create.spec.filters || []).length} filters) as a new screen ${quote(a.op.create.name)}: ${specWordsOf(a.op.create.spec)}` : null),
  })

  registerCapability({
    ...common,
    name: 'screener.duplicateSaved',
    risk: 'confirm',
    createsResource: true,
    summary: 'Copy a saved screen (one of the member\'s or a UCT starter) to a new saved screen with exactly the same definition (filters, sort, ranking, logic, view, columns).',
    hints: 'target = the ref of the savedScreenLibrary entry; screen = the id of the screen to copy (from yours, or a starter id from the screener entry\'s savedScreens); '
      + 'name = the new name as given, or null for "<name> copy" (do not ask for a name).',
    args: { type: 'object', properties: { screen: { type: 'string' }, name: { type: ['string', 'null'] } }, required: ['screen', 'name'], additionalProperties: false },
    check(st, { screen, name }) {
      if (!st.loaded) return "I couldn't read your saved screens — try again in a moment."
      if (!findAny(st, screen)) return "That screen isn't in your saved screens."
      return oneAtATime(st) || (name == null ? null : nameProblem(st, name))
    },
    apply(st, { screen, name }) {
      const src = findAny(st, screen)
      let to = name == null ? `${src.name} copy` : String(name).trim()
      if (name == null) for (let n = 2; st.mine.some(x => norm(x.name) === norm(to)); n += 1) to = `${src.name} copy ${n}`
      return { ...st, op: { create: { name: to.slice(0, MAX_NAME), spec: storable(src.spec), from: src.name } } }
    },
    describe: (b, a) => (a.op?.create ? `Copied the screen ${quote(a.op.create.from)} to a new saved screen ${quote(a.op.create.name)}` : null),
  })

  registerCapability({
    ...common,
    name: 'screener.renameSaved',
    risk: 'confirm',
    summary: 'Rename one of the member\'s own saved screens.',
    hints: 'target = the ref of the savedScreenLibrary entry; screen = the id of one of YOUR screens; name = the new name as given.',
    args: { type: 'object', properties: { screen: { type: 'string' }, name: { type: 'string' } }, required: ['screen', 'name'], additionalProperties: false },
    check(st, { screen, name }) {
      const s = findMine(st, screen)
      if (!s) return findAny(st, screen) ? "UCT's starter screens can't be renamed — copy it first." : "That screen isn't in your saved screens."
      if (String(name).trim() === s.name) return null
      return oneAtATime(st) || nameProblem(st, name, s.id)
    },
    apply(st, { screen, name }) {
      const s = findMine(st, screen)
      const to = String(name).trim()
      return to === s.name ? st : { ...st, op: { id: s.id, fromName: s.name, rename: to } }
    },
    noop: () => 'It already has that name',
    describe: (b, a) => (a.op?.rename ? `Renamed the screen ${quote(a.op.fromName)} to ${quote(a.op.rename)}` : null),
  })

  registerCapability({
    ...common,
    name: 'screener.deleteSaved',
    risk: 'confirm',
    reversible: false,
    summary: 'Delete one of the member\'s own saved screens (permanent). UCT\'s starter screens cannot be deleted.',
    hints: 'target = the ref of the savedScreenLibrary entry; screen = the id of one of YOUR screens. If more than one could be meant, clarify with the real names — '
      + 'never pick one by similarity. Deleting is always shown as a proposal first, so do not ask "are you sure?".',
    args: { type: 'object', properties: { screen: { type: 'string' } }, required: ['screen'], additionalProperties: false },
    check(st, { screen }) {
      if (!findMine(st, screen)) return findAny(st, screen) ? "UCT's starter screens can't be deleted." : "That screen isn't in your saved screens."
      return oneAtATime(st)
    },
    apply(st, { screen }) {
      const s = findMine(st, screen)
      return { ...st, op: { id: s.id, fromName: s.name, remove: true } }
    },
    describe: (b, a) => (a.op?.remove ? `Deleted the saved screen ${quote(a.op.fromName)} (permanent)` : null),
  })
}
