// Journal 2.0 — the note-connector PROVIDER ROSTER, as data (moved verbatim out of useNoteConnectors.js,
// 2026-12-26, bytes.notebook_first_open). The note view's source-removed notice (SourceRemovedNotice.jsx)
// names the app from it; it used to import the whole connectors hook (SWR, the status normalizers) to do
// so, into the Notebook's first open. useNoteConnectors.js re-exports it: one roster, never a copy.
//
// Provider roster (spec §1/§7, widened to the Microsoft Graph wave in
// Task 7, then to Obsidian's push transport in the 2026-09-02 plan's Task 5).
// `tokenKind` decides which connect UI a tile opens: 'token' ->
// ConnectTokenModal (paste fields), 'oauth' -> redirect to `redirectUrl`
// from the connect endpoint, 'device' -> ObsidianConnectModal (mints a
// connect code to paste into a locally-installed plugin — neither a paste
// nor a redirect; mirrors the backend's `connect_kind` vocabulary in
// `registry.py`, extended the same way and for the same reason). Order
// matches `registry.py`'s `_REGISTRY` insertion order (the backend's own
// "stable order" contract) — not load-bearing for correctness, just keeps
// the two sides from silently drifting.
export const NOTE_CONNECTOR_PROVIDERS = [
  { key: 'roam', label: 'Roam Research', tokenKind: 'token' },
  { key: 'craft', label: 'Craft', tokenKind: 'token' },
  { key: 'notion', label: 'Notion', tokenKind: 'oauth' },
  // `authoritativeListing`: the provider's listing is its own complete walk, so a note missing
  // from it was REMOVED there (the backend's `NoteProvider.enumeration_is_authoritative`; pinned
  // against it by api/services/journal_two/test_note_connectors_authoritative_parity.py). The
  // note view's "removed from" notice reads it; every other provider "no longer lists" the note.
  { key: 'obsidian', label: 'Obsidian', tokenKind: 'device', authoritativeListing: true },
  // Plan E Task 10. `beta` shows a "Beta" pill on the Settings tile (Evernote's own connection is beta).
  { key: 'evernote', label: 'Evernote', tokenKind: 'oauth', beta: true },
]
