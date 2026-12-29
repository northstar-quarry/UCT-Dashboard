// app/src/lib/persistence/memberOwner.js — the entry-chunk half of memberScope.js (Lane O1, 2026-12-20).
//
// ⚡ Kept tiny on purpose (Notebook first-open byte budget): the common arrival is the SAME member as the owner of this
// browser's member data, which costs one getItem here. Only a change of owner loads memberScope.js, which moves the data.

export const OWNER_KEY = 'uct.memberScope.owner'

/** Are this browser's live member keys recorded as `id`'s (signed in)? */
export function ownerIs(id) {
  try { return id != null && localStorage.getItem(OWNER_KEY) === String(id) } catch { return false }
}

/** Are they recorded as another account's than `id`'s, or as signed out? (No record at all: nobody else's.) */
export function storageIsAnothers(id) {
  try { const mark = localStorage.getItem(OWNER_KEY); return mark != null && mark !== String(id) } catch { return true }
}

/** The swap itself, loaded only when it has work to do. */
export const loadMemberScope = () => import('./memberScope')

/** Make this browser's member data `id`'s before anything renders for them (a no-op for the owner already recorded). */
export async function adoptMemberStorage(id) {
  if (id == null || ownerIs(id)) return
  const m = await loadMemberScope()
  m.reconcileMemberStorage(id)
}

/** Seal it to its owner: sign-out, or /me said nobody. */
export async function sealMemberStorageLazy() {
  const m = await loadMemberScope()
  m.sealMemberStorage()
}

// ─── The page's member ──────────────────────────────────────────────────────────
let pageMember = null
// (a test environment has no navigation: jsdom logs one; tests that need it install their own)
let reloader = import.meta.env?.MODE === 'test' ? () => {} : () => { try { window.location.reload() } catch { /* */ } }

/** A member was committed in this page. True when the page already held ANOTHER member, whose copies may still be in
 *  memory (a store that read storage once, a cache): AuthContext then reloads the page. */
export function notePageMember(id) {
  if (id == null) return false
  const prev = pageMember
  pageMember = String(id)
  return prev != null && prev !== pageMember
}

/** Reload the page (a different member arrived). */
export function reloadForNewMember() { reloader() }

/** Tests only. */
export function __setReloaderForTests(fn) { reloader = fn }
export function __resetMemberScopeForTests() { pageMember = null }
