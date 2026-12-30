/**
 * SourceRow — what a member reads about one source of a connected app. Every state is checked by its words AND by how loudly
 * they are said (`data-level`: 3 needs the member, 2 is worth knowing, none is fine), so the two can never contradict.
 */
import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import SourceRow, { BACKGROUND_SYNC_NOTICE } from './SourceRow'

const noop = () => {}

function makeSource(over = {}) {
  return {
    id: 's1',
    displayName: 'My Vault',
    remoteId: 'vault-1',
    syncEnabled: true,
    status: 'active',
    lastSyncAt: '2026-09-02T12:00:00Z',
    lastSyncStatus: 'ok',
    lastSyncError: null,
    counts: { notesCreated: 12, notesUpdated: 0, conflicts: 0 },
    ...over,
  }
}

function renderRow(source) {
  return render(
    <SourceRow source={source} onSync={noop} onTogglePause={noop} />,
  )
}

describe('SourceRow — a sync that stored nothing', () => {
  it('tells the member WHY, not just that something is amber', () => {
    renderRow(makeSource({
      lastSyncStatus: 'warning',
      lastSyncError: 'note "Q3 planning" is too large to store (212 KB limit)',
    }))
    // The reason is the actionable half: "with problems" alone gives a member nothing to do about it.
    expect(screen.getByText(/Q3 planning/)).toBeInTheDocument()
    expect(screen.getByText(/too large to store/)).toBeInTheDocument()
  })

  it('does not call a pass that stored nothing "synced"', () => {
    renderRow(makeSource({ lastSyncStatus: 'warning', lastSyncError: 'stored 0 of 13 notes' }))
    // `lastSyncAt` IS set — a sync did run — so the old label read
    // "synced 2 minutes ago" beside a warning about nothing being stored.
    // Literally true, and it is the line a member scans first.
    expect(screen.queryByText(/^synced /i)).not.toBeInTheDocument()
    expect(screen.getByText(/^Finished with problems \d+ days ago$/)).toHaveAttribute('data-level', '2')
  })

  it('leaves an ordinary healthy sync alone', () => {
    renderRow(makeSource())
    expect(screen.getByText(/^Synced \d+ days ago$/)).not.toHaveAttribute('data-level')
    expect(screen.queryByText(/finished with problems/i)).not.toBeInTheDocument()
  })

  it('a conflict count comes with a path to actually find and resolve it', () => {
    renderRow(makeSource({ counts: { notesCreated: 5, notesUpdated: 1, conflicts: 2 } }))
    const line = screen.getByText(/^2 notes have two versions, both tagged/)
    expect(line).toHaveTextContent('2 notes have two versions, both tagged sync-conflict. Open the Tags panel in your Notebook and keep the one you want.')
  })

  it('shows no conflict hint when there are none', () => {
    renderRow(makeSource({ counts: { notesCreated: 5, notesUpdated: 1, conflicts: 0 } }))
    expect(screen.queryByText(/sync-conflict/)).not.toBeInTheDocument()
  })

  it('still reports a hard failure as a failure, not a warning', () => {
    renderRow(makeSource({ lastSyncStatus: 'error', lastSyncError: 'token expired' }))
    expect(screen.getByText(/token expired/)).toBeInTheDocument()
    expect(screen.queryByText(/finished with problems/i)).not.toBeInTheDocument()
  })
})

describe('SourceRow — a broken connector (reconnect reachability)', () => {
  // The words "Connect it again" must come with the button that does it: Sync now only resubmits the same failing credentials.
  it('renders a Connect again button and calls onReconnect(source) when clicked', () => {
    const onReconnect = vi.fn()
    const source = makeSource({ status: 'broken', lastSyncStatus: 'error', lastSyncError: 'token expired' })
    render(
      <SourceRow source={source} onSync={noop} onTogglePause={noop} onReconnect={onReconnect} />,
    )
    expect(screen.getByText('Connect it again: new notes are not coming in')).toHaveAttribute('data-level', '3')
    expect(screen.queryByRole('button', { name: /sync now/i })).toBeNull()
    const btn = screen.getByRole('button', { name: 'Connect again' })
    fireEvent.click(btn)
    expect(onReconnect).toHaveBeenCalledTimes(1)
    expect(onReconnect).toHaveBeenCalledWith(source)
  })

  it('renders no Connect again button for a healthy source, even when the prop is supplied', () => {
    render(
      <SourceRow source={makeSource()} onSync={noop} onTogglePause={noop} onReconnect={vi.fn()} />,
    )
    expect(screen.queryByRole('button', { name: 'Connect again' })).not.toBeInTheDocument()
  })

  it('renders no Connect again button on a broken source when the caller supplies no handler', () => {
    renderRow(makeSource({ status: 'broken' }))
    expect(screen.queryByRole('button', { name: 'Connect again' })).not.toBeInTheDocument()
  })
})

// ── A failure is never called synced ────────────────────
// Every transient / rate-limited / unhandled TOTAL failure once read "synced 5 minutes ago", and a PARTIAL one (status stays
// "ok", per-note errors in `lastSyncError`) looked perfectly fine over notes that never landed.
describe('SourceRow — a failure is never called synced', () => {
  it('does not say "synced" when the last sync actually failed', () => {
    renderRow(makeSource({ lastSyncStatus: 'error', lastSyncError: 'rate limited' }))
    expect(screen.queryByText(/^synced /i)).not.toBeInTheDocument()
    expect(screen.getByText(/^The last sync did not work, \d+ days ago$/)).toHaveAttribute('data-level', '3')
  })

  it('does not report a clean sync when some notes did not land', () => {
    // status "ok" + error text is the engine's honest PARTIAL-failure shape.
    renderRow(makeSource({
      lastSyncStatus: 'ok',
      lastSyncError: 'note "Q3 planning" was too large to store',
    }))
    expect(screen.queryByText(/^synced [0-9]/i)).not.toBeInTheDocument()
    expect(screen.getByText(/^Synced with problems \d+ days ago$/)).toHaveAttribute('data-level', '2')
    expect(screen.getByText(/Q3 planning/)).toBeInTheDocument()
  })

  it('still reports an ordinary clean sync as simply synced', () => {
    renderRow(makeSource())
    expect(screen.getByText(/^Synced /)).toBeInTheDocument()
    expect(screen.queryByText(/problems|did not work/i)).not.toBeInTheDocument()
  })
})

// ── What a sync brought, pending removals, sync notices, recent syncs ────────
const BUSY = 'A sync is already running for this source. Its results will appear here when it finishes.'

function renderWith(source, props = {}) {
  return render(
    <SourceRow
      source={source}
      providerLabel="Notion"
      onSync={noop}
      onTogglePause={noop}
     
      {...props}
    />,
  )
}

describe('SourceRow — what the last sync brought, and pending removals', () => {
  it('says what came in, in one line, without the zeros', () => {
    renderWith(makeSource({ counts: { notesCreated: 1, notesUpdated: 0, notesSkipped: 1207, conflicts: 0 } }))
    expect(screen.getByText('1 new, 1,207 unchanged')).toBeInTheDocument()
  })

  it('says nothing of it before the first sync', () => {
    renderWith(makeSource({ lastSyncAt: null, lastSyncStatus: null, counts: { notesCreated: 0, notesUpdated: 0, notesSkipped: 0, conflicts: 0 } }))
    expect(screen.getByText('Not synced yet')).toBeInTheDocument()
    expect(screen.queryByText(/\b0\b|unchanged/)).toBeNull()
  })

  it('does not say the name of the app twice', () => {
    renderWith(makeSource({ displayName: 'Notion' }))
    expect(screen.queryByText('Notion')).toBeNull()
    expect(screen.getByRole('checkbox', { name: 'Sync Notion from Notion' })).toBeInTheDocument()
  })

  it('says a removal is not certain yet', () => {
    renderWith(makeSource({ pendingRemoval: 3 }))
    expect(screen.getByText('3 notes look removed in Notion. The next check makes sure.')).toBeInTheDocument()
  })

  it('singular pending copy', () => {
    renderWith(makeSource({ pendingRemoval: 1 }))
    expect(screen.getByText('1 note looks removed in Notion. The next check makes sure.')).toBeInTheDocument()
  })

  it('defaults the provider label', () => {
    render(<SourceRow source={makeSource({ pendingRemoval: 2 })} onSync={noop} onTogglePause={noop} />)
    expect(screen.getByText(/look removed in the source app\./)).toBeInTheDocument()
  })

  it('shows no pending line when none are pending', () => {
    renderWith(makeSource({ pendingRemoval: 0 }))
    expect(screen.queryByText(/look removed in|looks removed in/)).not.toBeInTheDocument()
  })
})

describe('SourceRow — what a Sync now press says', () => {
  const press = async () => {
    fireEvent.click(screen.getByRole('button', { name: /sync now/i }))
  }

  it('a busy press says a sync is already running', async () => {
    const onSync = vi.fn().mockRejectedValue({ status: 409, detail: BUSY })
    renderWith(makeSource(), { onSync })
    await press()
    expect(await screen.findByRole('status')).toHaveTextContent(BUSY)
  })

  it('a busy press never renders a non-string detail raw', async () => {
    const onSync = vi.fn().mockRejectedValue({ status: 409, detail: [{ msg: 'x' }] })
    renderWith(makeSource(), { onSync })
    await press()
    expect(await screen.findByRole('status')).toHaveTextContent(BUSY)
  })

  it('a failure is said in our own words, never as the server put it', async () => {
    for (const [err, words] of [
      [{ status: 503, detail: 'Roam graph is cold-starting (503)' }, 'Notion cannot be reached right now. Try again in a few minutes.'],
      [{ status: 429, detail: 'rate limit exceeded' }, 'Notion is busy right now. Try again in a minute.'],
      [{ status: 500, detail: [{ msg: 'y' }] }, 'The sync did not work. Try again in a few minutes.'],
    ]) {
      const { unmount } = renderWith(makeSource(), { onSync: vi.fn().mockRejectedValue(err) })
      await press()
      const line = await screen.findByRole('status')
      expect(line).toHaveTextContent(new RegExp(`^${words}$`))
      expect(line).toHaveAttribute('data-level', '3')
      unmount()
    }
  })

  it('a switch that did not go through is said, never swallowed', async () => {
    renderWith(makeSource(), { onTogglePause: vi.fn().mockRejectedValue(new Error('500')) })
    fireEvent.click(screen.getByRole('checkbox'))
    expect(await screen.findByRole('status')).toHaveTextContent("Couldn't turn syncing off. Try again.")
  })

  it('a rate-limited press explains why removals were not checked', async () => {
    const next = '2026-11-01T15:30:00Z'
    const onSync = vi.fn().mockResolvedValue({
      status: 'ok',
      removalCheck: { ran: false, reason: 'rate_limited', pending: 0, severed: 0, nextAllowedAt: next },
    })
    renderWith(makeSource(), { onSync })
    await press()
    const t = new Date(next).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    const note = await screen.findByRole('status')
    expect(note).toHaveTextContent(
      `Removals were checked less than 10 minutes ago, so this sync brought in new and edited notes only. Press Sync now again after ${t} to check for removals.`,
    )
  })

  it('a rate-limited press with no nextAllowedAt still renders a sentence', async () => {
    const onSync = vi.fn().mockResolvedValue({
      status: 'ok',
      removalCheck: { ran: false, reason: 'rate_limited', pending: 0, severed: 0, nextAllowedAt: null },
    })
    renderWith(makeSource(), { onSync })
    await press()
    const note = await screen.findByRole('status')
    expect(note.textContent).not.toMatch(/Invalid|undefined|null/)
    expect(note).toHaveTextContent(/Removals were checked less than 10 minutes ago/)
  })

  it('refused and enumeration_failed say what happened', async () => {
    const onSync = vi.fn()
      // The server sends `ran: true` for a refusal: enumeration ran, the <50% guard refused.
      .mockResolvedValueOnce({ status: 'ok', removalCheck: { ran: true, reason: 'refused', pending: 0, severed: 0, nextAllowedAt: null } })
      .mockResolvedValueOnce({ status: 'ok', removalCheck: { ran: false, reason: 'enumeration_failed', pending: 0, severed: 0, nextAllowedAt: null } })
    renderWith(makeSource(), { onSync })
    await press()
    expect(await screen.findByRole('status')).toHaveTextContent(
      "Couldn't confirm removals this time: Notion returned far fewer notes than expected, so nothing was changed.",
    )
    await waitFor(() => expect(screen.getByRole('button', { name: /sync now/i })).not.toBeDisabled())
    await press()
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(
      "Couldn't check Notion for removals this time. New and edited notes were still synced.",
    ))
  })

  it('a clean result clears the previous notice and adds none', async () => {
    const onSync = vi.fn()
      .mockRejectedValueOnce({ status: 409, detail: BUSY })
      .mockResolvedValueOnce({ status: 'ok', removalCheck: { ran: true, reason: null, pending: 0, severed: 0, nextAllowedAt: null } })
    renderWith(makeSource(), { onSync })
    await press()
    await screen.findByRole('status')
    await waitFor(() => expect(screen.getByRole('button', { name: /sync now/i })).not.toBeDisabled())
    await press()
    await waitFor(() => expect(screen.queryByRole('status')).not.toBeInTheDocument())
  })
})

describe('SourceRow — Recent syncs', () => {
  const ROW = {
    id: 1, at: '2026-11-01T12:00:00Z', status: 'ok', created: 2, updated: 1, skipped: 4, conflicts: 0,
    sourceDeleted: 0, failures: [{ noteTitle: 'Big note', name: 'big.png', reason: 'Too large to store (212 KB limit)' }],
    failuresUnreadable: false,
  }

  it('is hidden without onLoadLog or a first sync', () => {
    renderWith(makeSource())
    expect(screen.queryByRole('button', { name: /recent syncs/i })).not.toBeInTheDocument()
    renderWith(makeSource({ lastSyncAt: null }), { onLoadLog: vi.fn() })
    expect(screen.queryByRole('button', { name: /recent syncs/i })).not.toBeInTheDocument()
  })

  it('names how many items did not come over', () => {
    renderWith(makeSource({ lastFailureCount: 2 }), { onLoadLog: vi.fn() })
    expect(screen.getByRole('button', { name: "Recent syncs, 2 items didn't come over" })).toBeInTheDocument()
  })

  it('an unreadable last sync keeps the Recent syncs path and says so', async () => {
    const onLoadLog = vi.fn().mockResolvedValue([{ ...ROW, failures: [], failuresUnreadable: true }])
    renderWith(makeSource({ lastSyncAt: null, lastFailureCount: 0, lastFailuresUnreadable: true }), { onLoadLog })
    const btn = screen.getByRole('button', { name: "Recent syncs, details of the last one couldn't be read" })
    fireEvent.click(btn)
    expect(await screen.findByText('What did not come over in this sync couldn’t be read.')).toBeInTheDocument()
  })

  it('singular item label', () => {
    renderWith(makeSource({ lastFailureCount: 1 }), { onLoadLog: vi.fn() })
    expect(screen.getByRole('button', { name: "Recent syncs, 1 item didn't come over" })).toBeInTheDocument()
  })

  it('recent syncs list what did not come over, verbatim', async () => {
    const onLoadLog = vi.fn().mockResolvedValue([{ ...ROW, conflicts: 2, sourceDeleted: 1 }])
    renderWith(makeSource(), { onLoadLog })
    const btn = screen.getByRole('button', { name: /^recent syncs/i })
    expect(btn).toHaveAttribute('aria-expanded', 'false')
    fireEvent.click(btn)
    expect(btn).toHaveAttribute('aria-expanded', 'true')
    expect(await screen.findByText(/days ago: 2 new, 1 updated, 4 unchanged, 2 conflicts, 1 removed$/)).toBeInTheDocument()
    expect(screen.getByText('Big note: big.png, Too large to store (212 KB limit)')).toBeInTheDocument()
  })

  it('omits the name segment and zero conflicts/removed', async () => {
    const onLoadLog = vi.fn().mockResolvedValue([{ ...ROW, failures: [{ noteTitle: 'N', name: '', reason: 'bad' }] }])
    renderWith(makeSource(), { onLoadLog })
    fireEvent.click(screen.getByRole('button', { name: /^recent syncs/i }))
    expect(await screen.findByText('N: bad')).toBeInTheDocument()
    expect(screen.queryByText(/conflicts|removed/)).not.toBeInTheDocument()
  })

  it('recent syncs never reads as "nothing failed" when details were unreadable', async () => {
    const onLoadLog = vi.fn().mockResolvedValue([{ ...ROW, failures: [], failuresUnreadable: true }])
    renderWith(makeSource(), { onLoadLog })
    fireEvent.click(screen.getByRole('button', { name: /^recent syncs/i }))
    expect(await screen.findByText('What did not come over in this sync couldn’t be read.')).toBeInTheDocument()
  })

  it('loads the log once, on first expand', async () => {
    const onLoadLog = vi.fn().mockResolvedValue([ROW])
    renderWith(makeSource(), { onLoadLog })
    const btn = screen.getByRole('button', { name: /^recent syncs/i })
    expect(onLoadLog).not.toHaveBeenCalled()
    fireEvent.click(btn)
    await screen.findByText(/4 unchanged/)
    fireEvent.click(btn)
    fireEvent.click(btn)
    expect(onLoadLog).toHaveBeenCalledTimes(1)
    expect(onLoadLog).toHaveBeenCalledWith(expect.objectContaining({ id: 's1' }))
  })

  it('a rejected load shows its message and Try again reloads', async () => {
    const onLoadLog = vi.fn()
      .mockRejectedValueOnce(new Error('500'))
      .mockResolvedValueOnce([ROW])
    renderWith(makeSource(), { onLoadLog })
    fireEvent.click(screen.getByRole('button', { name: /^recent syncs/i }))
    expect(await screen.findByText(/^Couldn’t load the recent syncs\./)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /try again/i }))
    expect(await screen.findByText(/4 unchanged/)).toBeInTheDocument()
    expect(onLoadLog).toHaveBeenCalledTimes(2)
  })
})

describe('SourceRow — Recent syncs after a run (fix round 1)', () => {
  const OLD = { id: 1, at: '2026-11-01T12:00:00Z', status: 'ok', created: 1, updated: 0, skipped: 0, conflicts: 0, sourceDeleted: 0, failures: [], failuresUnreadable: false }
  const NEW = { ...OLD, id: 2, created: 9, skipped: 3 }

  it('with the log open, a completed sync reloads it and shows the new row', async () => {
    const onLoadLog = vi.fn().mockResolvedValueOnce([OLD]).mockResolvedValueOnce([NEW, OLD])
    const onSync = vi.fn().mockResolvedValue({ status: 'ok', removalCheck: null })
    renderWith(makeSource(), { onLoadLog, onSync })
    fireEvent.click(screen.getByRole('button', { name: /^recent syncs/i }))
    await screen.findByText(/ago: 1 new$/)
    fireEvent.click(screen.getByRole('button', { name: /sync now/i }))
    expect(await screen.findByText(/ago: 9 new, 3 unchanged$/)).toBeInTheDocument()
    expect(onLoadLog).toHaveBeenCalledTimes(2)
  })

  it('a sync while closed makes the next expand load fresh rows', async () => {
    const onLoadLog = vi.fn().mockResolvedValueOnce([OLD]).mockResolvedValueOnce([NEW])
    const onSync = vi.fn().mockResolvedValue({ status: 'ok', removalCheck: null })
    renderWith(makeSource(), { onLoadLog, onSync })
    const btn = screen.getByRole('button', { name: /^recent syncs/i })
    fireEvent.click(btn)
    await screen.findByText(/1 new/)
    fireEvent.click(btn)
    fireEvent.click(screen.getByRole('button', { name: /sync now/i }))
    await waitFor(() => expect(screen.getByRole('button', { name: /sync now/i })).not.toBeDisabled())
    expect(onLoadLog).toHaveBeenCalledTimes(1)
    fireEvent.click(btn)
    expect(await screen.findByText(/9 new/)).toBeInTheDocument()
  })

  it('a changed lastSyncAt (background run) reloads an open log', async () => {
    const onLoadLog = vi.fn().mockResolvedValueOnce([OLD]).mockResolvedValueOnce([NEW])
    const { rerender } = renderWith(makeSource(), { onLoadLog })
    fireEvent.click(screen.getByRole('button', { name: /^recent syncs/i }))
    await screen.findByText(/1 new/)
    rerender(
      <SourceRow source={makeSource({ lastSyncAt: '2026-09-02T12:05:00Z' })} providerLabel="Notion" onLoadLog={onLoadLog} onSync={noop} onTogglePause={noop} />,
    )
    expect(await screen.findByText(/9 new/)).toBeInTheDocument()
  })

  it('a source whose every sync failed can still open its failure details', async () => {
    const onLoadLog = vi.fn().mockResolvedValue([{ ...OLD, failures: [{ noteTitle: 'T', name: '', reason: 'nope' }] }])
    renderWith(makeSource({ lastSyncAt: null, lastFailureCount: 1 }), { onLoadLog })
    fireEvent.click(screen.getByRole('button', { name: "Recent syncs, 1 item didn't come over" }))
    expect(await screen.findByText('T: nope')).toBeInTheDocument()
  })
})

describe('SourceRow — Obsidian plugin update hint', () => {
  it('tells a member on an old Obsidian plugin that updating brings images', () => {
    renderRow(makeSource({ provider: 'obsidian', pluginVersion: null, pluginSupportsAttachments: false }))
    expect(screen.getByText(/^Images and files from this vault are not syncing yet\. Update UCT Notebook Sync in Obsidian to bring them over/)).toBeInTheDocument()
    expect(screen.getByText(/Settings, Community plugins, Check for updates/)).toBeInTheDocument()
  })

  it('shows no update hint for 0.2.0+, for other providers, or when the server sent no field', () => {
    const hint = /Update UCT Notebook Sync/
    const { unmount: u1 } = renderRow(makeSource({ provider: 'obsidian', pluginVersion: '0.2.0', pluginSupportsAttachments: true }))
    expect(screen.queryByText(hint)).toBeNull()
    u1()
    const { unmount: u2 } = renderRow(makeSource({ provider: 'notion', pluginSupportsAttachments: false }))
    expect(screen.queryByText(hint)).toBeNull()
    u2()
    renderRow(makeSource({ provider: 'obsidian', pluginSupportsAttachments: null }))
    expect(screen.queryByText(hint)).toBeNull()
  })
})

// L1 (live audit 2026-11-03): the per-source sync checkbox was named just "On" by a screen
// reader, so a member with two sources could not tell which one it paused.
describe('SourceRow — the sync checkbox names its source', () => {
  it('is labelled with the source and its app', () => {
    render(
      <SourceRow source={makeSource({ displayName: 'Acme' })} providerLabel="Notion"
        onSync={noop} onTogglePause={noop} />,
    )
    const box = screen.getByRole('checkbox', { name: 'Sync Acme from Notion' })
    expect(box).toBeChecked()
  })

  it('falls back to the remote id when the source has no display name', () => {
    render(
      <SourceRow source={makeSource({ displayName: null, syncEnabled: false })} providerLabel="Obsidian"
        onSync={noop} onTogglePause={noop} />,
    )
    expect(screen.getByRole('checkbox', { name: 'Sync vault-1 from Obsidian' })).not.toBeChecked()
    expect(screen.getByText('Syncing is turned off')).toBeInTheDocument()
  })
})

// ── A first import still catching up (live gate 2026-11-03) ──────────────────
// Evernote's per-minute limit cut the owner's first import at 75 of 215 notes and the row read
// "140 notes couldn't be read" under an amber "synced with problems". The engine now records
// `lastSyncStatus: 'importing'` with a progress sentence and books a quick follow-up pass; the
// row must read as in progress, not as a failure.
describe('SourceRow — a first import still catching up', () => {
  const PROGRESS = 'Still importing from Evernote: 75 of 215 notes so far. The rest will come in over the next few minutes.'

  it('reads as in progress, once: the sentence with its numbers is the state', () => {
    renderRow(makeSource({
      lastSyncStatus: 'importing', lastSyncError: PROGRESS,
      warmingUntil: '2026-11-03T15:05:00+00:00',
    }))
    expect(screen.getAllByText(/still importing/i)).toHaveLength(1)
    expect(screen.getByText(PROGRESS)).not.toHaveAttribute('data-level')
    expect(screen.queryByText(/problems|did not work/i)).not.toBeInTheDocument()
  })

  it('a genuine failure beside the progress keeps its failure look', () => {
    renderRow(makeSource({
      lastSyncStatus: 'ok',
      lastSyncError: `${PROGRESS} 1 note couldn't be read from Evernote this time. It will be tried again on the next sync.`,
      warmingUntil: '2026-11-03T15:05:00+00:00',
    }))
    expect(screen.getByText(/synced with problems/i)).toHaveAttribute('data-level', '2')
    expect(screen.getByText(/1 note couldn't be read from Evernote this time/)).toBeInTheDocument()
  })
})

// ── Sync now in the background (Evernote rate-limit fix round 1, I3) ─────────
describe('SourceRow — a background sync', () => {
  it('reads "Syncing now" while the server says a pass is running', () => {
    renderRow(makeSource({ syncing: true }))
    expect(screen.getByText('Syncing now')).not.toHaveAttribute('data-level')
  })

  it('says it waits for its turn while the pass waits for a slot (D4-2)', () => {
    renderRow(makeSource({ queued: true, syncing: false }))
    expect(screen.getByText('Waiting for its turn to sync')).not.toHaveAttribute('data-level')
    expect(screen.queryByText(/syncing now/i)).not.toBeInTheDocument()
  })

  it('a started background press says so, never an error', async () => {
    const onSync = vi.fn().mockResolvedValue({ status: 'started', removalCheck: null })
    render(<SourceRow source={makeSource()} onSync={onSync} onTogglePause={noop} />)
    fireEvent.click(screen.getByRole('button', { name: /sync now/i }))
    await waitFor(() => expect(screen.getByText(BACKGROUND_SYNC_NOTICE)).toBeInTheDocument())
    expect(screen.queryByText(/failed|try again/i)).not.toBeInTheDocument()
  })
})
