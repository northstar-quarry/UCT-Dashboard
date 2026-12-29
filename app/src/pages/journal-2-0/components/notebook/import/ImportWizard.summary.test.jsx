// Plan B Task 11: the arrival screen's report of what was kept, not copied, or not connected,
// and the running step's Stop. `runImport` is replaced here (and only here) so each test can
// hand the wizard an exact result; the real pipeline's shapes are pinned in commit.test.js.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import ImportWizard from './ImportWizard'
import { REPORT_TITLES, reportKind, whyNotSaved } from './importWords'
import { runImport } from '../../../lib/importer/commit'
import { importNoticeText, MEDIA_RETRY_MAX_ATTEMPTS } from '../../../lib/importNoticeText'
import { choicesOf, choose } from '../../../tabs/__tests__/menuDoors'

vi.mock('../../../lib/importer/commit', async (importOriginal) => {
  const real = await importOriginal()
  return { ...real, runImport: vi.fn() }
})

const mdFile = (name = 'hello.md') => new File(['# Hello'], name, { type: 'text/markdown' })

const RESULT = (extra = {}) => ({
  created: 1, updated: 0, skipped: 0, recovered: 0, failures: [], failedBatches: [],
  outcomes: { 'file:hello.md': 'created' }, importedNoteIds: [], attentionKeys: [],
  notices: [], unconnectedLinks: [], keptEdited: [], stopped: false, ...extra,
})

// The one button of the review: it says how many notes it will bring in.
const IMPORT = /^Import \d+ notes?$/

async function toPreview(files = [mdFile()], props = {}) {
  render(<ImportWizard open onClose={() => {}} onImported={() => {}} {...props} />)
  fireEvent.change(screen.getByTestId('import-file-input'), { target: { files } })
  await waitFor(() => expect(screen.getByRole('button', { name: IMPORT })).toBeInTheDocument(), { timeout: 10000 })
}
/** The report's rows, one folder each: `{folder: what happened in it}`. */
const byFolder = () => Object.fromEntries(within(screen.getByRole('list', { name: 'By folder' })).getAllByRole('listitem')
  .map((li) => [...li.children].map((c) => c.textContent)))

describe('ImportWizard — the report of what was kept, not copied, or not connected', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(async (url) => {
      const u = String(url)
      if (u.endsWith('/import/check')) return new Response(JSON.stringify({ existing: {} }))
      if (u.endsWith('/note-folders')) return new Response(JSON.stringify({ folders: [] }))
      if (u.endsWith('/enrichment/scan')) return new Response(JSON.stringify({ candidates: [], scanned: 0 }))
      return new Response(JSON.stringify({ ok: true }))
    }))
    runImport.mockReset()
  })
  afterEach(() => vi.restoreAllMocks())

  it('shows kept-edited, could-not-copy and not-connected sections from the result', async () => {
    runImport.mockResolvedValue(RESULT({
      keptEdited: [{ name: 'My trade plan', importKey: 'file:plan.md' }],
      notices: [
        { note: 'Hello', importKey: 'file:hello.md', reason: 'fetch_failed', name: 'chart.png', sourceUrl: 'https://cdn.example.com/chart.png' },
        { note: 'Hello', importKey: 'file:hello.md', reason: 'too_large', name: 'deck.pdf', sourceUrl: null },
      ],
      unconnectedLinks: [{ note: 'Hello', text: 'Q3 review' }],
    }))
    await toPreview()
    fireEvent.click(screen.getByRole('button', { name: IMPORT }))
    await waitFor(() => expect(screen.getByText('Import complete')).toBeInTheDocument(), { timeout: 10000 })

    const kept = screen.getByRole('region', { name: 'Kept as you edited them' })
    expect(within(kept).getByText('My trade plan')).toBeInTheDocument()
    expect(within(kept).getByText(
      'You have changed these since they were imported, so they were left as they are.',
    )).toBeInTheDocument()

    const notCopied = screen.getByRole('region', { name: "Couldn't be copied" })
    const rows = within(notCopied).getAllByRole('listitem')
    expect(rows).toHaveLength(2)
    // the notice sentence is the in-note one (final: never "retrying on the next sync")
    const sentence = importNoticeText({ reason: 'fetch_failed', name: 'chart.png', attempts: MEDIA_RETRY_MAX_ATTEMPTS })
    expect(sentence).not.toMatch(/retrying/i)
    expect(within(rows[0]).getByText('Hello')).toBeInTheDocument()
    expect(within(rows[0]).getByText(sentence, { exact: false })).toBeInTheDocument()
    const link = within(rows[0]).getByRole('link')
    expect(link).toHaveAttribute('href', 'https://cdn.example.com/chart.png')
    expect(link).toHaveAttribute('rel', expect.stringContaining('noopener'))
    expect(within(rows[1]).queryByRole('link')).toBeNull()
    expect(within(rows[1]).getByText(importNoticeText({ reason: 'too_large', name: 'deck.pdf', attempts: MEDIA_RETRY_MAX_ATTEMPTS }), { exact: false })).toBeInTheDocument()

    const unconnected = screen.getByRole('region', { name: 'Links not connected yet' })
    expect(within(unconnected).getByText('Q3 review', { exact: false })).toBeInTheDocument()
    expect(within(unconnected).getByText('They connect by themselves when the note they point to is imported.')).toBeInTheDocument()
  })

  it('renders none of the three sections when there is nothing to report', async () => {
    runImport.mockResolvedValue(RESULT())
    await toPreview()
    fireEvent.click(screen.getByRole('button', { name: IMPORT }))
    await waitFor(() => expect(screen.getByText('Import complete')).toBeInTheDocument(), { timeout: 10000 })
    expect(screen.queryByRole('region', { name: 'Kept as you edited them' })).toBeNull()
    expect(screen.queryByRole('region', { name: "Couldn't be copied" })).toBeNull()
    expect(screen.queryByRole('region', { name: 'Links not connected yet' })).toBeNull()
  })

  it('the per-folder breakdown counts recovered as arrived and kept-as-edited as unchanged', async () => {
    runImport.mockResolvedValue(RESULT({
      created: 0, recovered: 1, keptEdited: [{ name: 'b', importKey: 'file:b.md' }],
      outcomes: { 'file:a.md': 'recovered', 'file:b.md': 'kept_edited' },
    }))
    await toPreview([mdFile('a.md'), mdFile('b.md')])
    fireEvent.click(screen.getByRole('button', { name: IMPORT }))
    await waitFor(() => expect(screen.getByText('Import complete')).toBeInTheDocument(), { timeout: 10000 })
    expect(byFolder()).toEqual({ Unfiled: '1 arrived, 1 unchanged' })
    expect(screen.getByText('Imported 1 note.')).toBeInTheDocument()
    expect(screen.getByText('1 recovered')).toBeInTheDocument()     // not a new note: said
  })

  // ⛔ Audit 2026-11-05, spec S5 (B9): the breakdown said "Unfiled" for notes imported into a folder
  // the member CHOSE -- it labelled each note by its own source folder, ignoring the destination.
  it('a chosen destination folder is named in the breakdown, never "Unfiled"', async () => {
    vi.stubGlobal('fetch', vi.fn(async (url) => {
      const u = String(url)
      if (u.endsWith('/import/check')) return new Response(JSON.stringify({ existing: {} }))
      if (u.endsWith('/note-folders')) return new Response(JSON.stringify({ folders: [{ id: 'f9', name: 'Swing ideas', parentId: null }] }))
      if (u.endsWith('/enrichment/scan')) return new Response(JSON.stringify({ candidates: [], scanned: 0 }))
      return new Response(JSON.stringify({ ok: true }))
    }))
    runImport.mockResolvedValue(RESULT())
    const onShow = vi.fn()
    await toPreview(undefined, { onShow })
    await waitFor(() => expect(choicesOf('Folder to import into')).toEqual(['Imported from Files', 'Swing ideas']))
    choose('Folder to import into', 'Swing ideas')
    fireEvent.click(screen.getByRole('button', { name: IMPORT }))
    await waitFor(() => expect(screen.getByText('Import complete')).toBeInTheDocument(), { timeout: 10000 })
    expect(runImport).toHaveBeenCalledWith(expect.objectContaining({ destFolderId: 'f9' }))
    expect(byFolder()).toEqual({ 'Swing ideas': '1 arrived' })
    // ...and that is where the report's one button goes.
    fireEvent.click(screen.getByRole('button', { name: 'Show the notes' }))
    expect(onShow).toHaveBeenCalledWith('f9')
  })

  it('a note that arrived with a file that did not come over counts under Needs attention', async () => {
    // Live audit 2026-11-03, F3: an Obsidian note whose `![[ov-gone.png]]` is not in the zip
    // arrives with a not-found notice. The folder table said Needs attention "—" while the
    // note held a notice; `attentionKeys` (a dropped media item, a failed final save) is the
    // runImport field that names it. Each note counts once, so the row still sums.
    runImport.mockResolvedValue(RESULT({
      created: 2, outcomes: { 'file:a.md': 'created', 'file:b.md': 'created' },
      attentionKeys: ['file:b.md'],
      notices: [{ note: 'b', importKey: 'file:b.md', reason: 'not_found', name: 'ov-gone.png', sourceUrl: null }],
    }))
    await toPreview([mdFile('a.md'), mdFile('b.md')])
    fireEvent.click(screen.getByRole('button', { name: IMPORT }))
    await waitFor(() => expect(screen.getByText('Import complete')).toBeInTheDocument(), { timeout: 10000 })
    expect(byFolder()).toEqual({ Unfiled: '1 arrived, 1 needs attention' })
    // Fix round 1, M-3: the headline agrees with the rows (both notes are in the notebook).
    expect(screen.getByText('Imported 2 notes (1 needs attention).')).toBeInTheDocument()
    const notCopied = screen.getByRole('region', { name: "Couldn't be copied" })
    expect(within(notCopied).getByText("ov-gone.png wasn't found in the vault.", { exact: false })).toBeInTheDocument()
  })

  it('the headline names how many imported notes need attention, in the plural too', async () => {
    runImport.mockResolvedValue(RESULT({
      created: 3, outcomes: { 'file:a.md': 'created', 'file:b.md': 'created', 'file:c.md': 'created' },
      // a key with no arrived outcome is not an imported note and is not counted here
      attentionKeys: ['file:a.md', 'file:b.md', 'file:gone.md'],
    }))
    await toPreview([mdFile('a.md'), mdFile('b.md'), mdFile('c.md')])
    fireEvent.click(screen.getByRole('button', { name: IMPORT }))
    await waitFor(() => expect(screen.getByText('Import complete')).toBeInTheDocument(), { timeout: 10000 })
    expect(screen.getByText('Imported 3 notes (2 need attention).')).toBeInTheDocument()
  })

  it('Stop really stops the import: runImport is told, and the screen says what was saved', async () => {
    let seenCancel = null
    runImport.mockImplementation(async ({ isCancelled }) => {
      seenCancel = isCancelled
      await waitFor(() => expect(isCancelled()).toBe(true), { timeout: 5000 })
      return RESULT({ stopped: true })
    })
    await toPreview()
    fireEvent.click(screen.getByRole('button', { name: IMPORT }))
    const stop = await screen.findByRole('button', { name: /stop import/i }, { timeout: 10000 })
    await waitFor(() => expect(typeof seenCancel).toBe('function'), { timeout: 10000 })
    expect(seenCancel()).toBe(false)
    fireEvent.click(stop)
    await waitFor(() => expect(screen.getByText(/You stopped this import/)).toBeInTheDocument(), { timeout: 10000 })
  })

  it('shows per-item progress within a note', async () => {
    let finish
    runImport.mockImplementation(({ onProgress }) => new Promise((resolve) => {
      onProgress({ phase: 'commit', done: 0, total: 1, note: 'Hello', itemDone: 1, itemTotal: 4 })
      finish = () => resolve(RESULT())
    }))
    await toPreview()
    fireEvent.click(screen.getByRole('button', { name: IMPORT }))
    await waitFor(() => expect(screen.getByText('“Hello”, file 2 of 4')).toBeInTheDocument(), { timeout: 10000 })
    // M5: announced politely to a screen reader as it moves
    expect(screen.getByTestId('import-item-progress')).toHaveAttribute('aria-live', 'polite')
    finish()
    await waitFor(() => expect(screen.getByText('Import complete')).toBeInTheDocument(), { timeout: 10000 })
  })

  it('I2 + M3: notes a Stop cut off are named apart, never counted as imported, and the title says stopped', async () => {
    runImport.mockResolvedValue(RESULT({
      created: 0, stopped: true,
      outcomes: { 'file:hello.md': 'unfinished' },
      unfinished: [{ name: 'Hello', importKey: 'file:hello.md' }],
    }))
    await toPreview()
    fireEvent.click(screen.getByRole('button', { name: IMPORT }))
    await waitFor(() => expect(screen.getByText('Import stopped')).toBeInTheDocument(), { timeout: 10000 })
    expect(screen.queryByText('Import complete')).toBeNull()
    expect(screen.getByText('No note was finished before you stopped.')).toBeInTheDocument()
    expect(screen.queryByText(/^Imported /)).toBeNull()
    const section = screen.getByRole('region', { name: 'Stopped before finishing' })
    expect(within(section).getByText('Hello')).toBeInTheDocument()
    expect(within(section).getByText('Import the same files again to finish them.')).toBeInTheDocument()
    expect(byFolder()).toEqual({ Unfiled: '1 needs attention' })
    expect(screen.getByRole('button', { name: 'Import the rest' })).toBeInTheDocument()
  })

  it('M1: a long report shows its first 50 rows and says how many more', async () => {
    const notices = Array.from({ length: 60 }, (_, i) => ({
      note: `Note ${i}`, importKey: `file:n${i}.md`, reason: 'upload_failed', name: `p${i}.png`, sourceUrl: null }))
    runImport.mockResolvedValue(RESULT({ notices }))
    await toPreview()
    fireEvent.click(screen.getByRole('button', { name: IMPORT }))
    await waitFor(() => expect(screen.getByText('Import complete')).toBeInTheDocument(), { timeout: 10000 })
    const section = screen.getByRole('region', { name: "Couldn't be copied" })
    const rows = within(section).getAllByRole('listitem')
    expect(rows).toHaveLength(51)
    expect(rows[50]).toHaveTextContent('and 10 more')
    expect(within(section).queryByText('Note 50')).toBeNull()
  })

  it('M2: Stop during conversion returns to the preview with nothing sent', async () => {
    runImport.mockResolvedValue(RESULT())
    await toPreview()
    fireEvent.click(screen.getByRole('button', { name: IMPORT }))
    fireEvent.click(screen.getByRole('button', { name: /stop import/i }))
    await waitFor(() => expect(screen.getByText(/Import stopped before anything was saved/)).toBeInTheDocument(), { timeout: 10000 })
    expect(screen.getByRole('button', { name: IMPORT })).toBeInTheDocument()
    expect(runImport).not.toHaveBeenCalled()
  })

  it('a run that saved nothing says so and why: no tick, no "complete", and it can be tried again', async () => {
    runImport.mockResolvedValue(RESULT({
      created: 0, outcomes: { 'file:hello.md': 'batch_failed' },
      failedBatches: [{ batch: 1, notes: 1, reason: 'HTTP 503: the database is busy' }],
    }))
    await toPreview(undefined, { onShow: vi.fn() })
    fireEvent.click(screen.getByRole('button', { name: IMPORT }))
    const dialog = await screen.findByRole('dialog', { name: 'Nothing was imported' }, { timeout: 10000 })
    expect(document.querySelector('[data-import-report]').getAttribute('data-import-report')).toBe('failed')
    expect(within(dialog).getByText('The server could not save them just now.')).toBeInTheDocument()
    expect(within(dialog).getByText('Nothing was added to your Notebook, and nothing in it was changed.')).toBeInTheDocument()
    expect(within(within(dialog).getByRole('region', { name: 'Not imported' })).getByText('Hello')).toBeInTheDocument()
    expect(dialog).not.toHaveTextContent(/503|database|complete|Batch/i)
    expect(dialog.querySelector('[class*="good"]')).toBeNull()
    expect(within(dialog).queryByRole('list', { name: 'By folder' })).toBeNull()        // no folder got anything
    expect(within(dialog).queryByRole('button', { name: 'Show the notes' })).toBeNull()
    // CONTROL for the mark: a run that worked has the tick.
    runImport.mockResolvedValue(RESULT())
    fireEvent.click(within(dialog).getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(screen.getByRole('dialog', { name: 'Import complete' })).toBeInTheDocument(), { timeout: 10000 })
    expect(runImport).toHaveBeenCalledTimes(2)
    expect(document.querySelector('[data-import-report="done"] [class*="good"]')).not.toBeNull()
  })

  it('a run that saved some and lost some is not "complete": it names what is missing, once, in plain words', async () => {
    runImport.mockResolvedValue(RESULT({
      created: 1, outcomes: { 'file:a.md': 'created', 'file:b.md': 'batch_failed' },
      failedBatches: [{ batch: 2, notes: 1, reason: 'Failed to fetch' }],
    }))
    await toPreview([mdFile('a.md'), new File(['# Lost one'], 'b.md', { type: 'text/markdown' })])
    fireEvent.click(screen.getByRole('button', { name: IMPORT }))
    const dialog = await screen.findByRole('dialog', { name: 'Imported, with some left out' }, { timeout: 10000 })
    expect(within(dialog).getByText('Imported 1 note.')).toBeInTheDocument()
    const lost = within(dialog).getByRole('region', { name: 'Needs attention' })
    // Its answer never came: it may be in the Notebook, so nothing says that it is not.
    expect(lost).toHaveTextContent('1 note may not be saved. The connection was lost while sending them.')
    expect(lost).toHaveTextContent('Importing the same files again tries only these. Nothing is added twice.')
    expect(within(lost).getByText('Lost one')).toBeInTheDocument()
    expect(dialog).not.toHaveTextContent(/fetch/)
    expect(within(dialog).getByRole('button', { name: 'Try the rest again' })).toBeInTheDocument()
  })

  // ⚰️ "Nothing was imported" and "Nothing was added to your Notebook" stood there although the server may have saved
  // every note: the answer is what got lost.
  it.each([
    ['the reply could not be read', 'They were sent, but the answer was lost, so some may be in your Notebook already.'],
    ['Failed to fetch', 'The connection was lost while sending them.'],
    ['HTTP 502', 'They were sent, but the answer was lost, so some may be in your Notebook already.'],
  ])('an answer that got lost (%s) is not "nothing was imported"', async (reason, said) => {
    runImport.mockResolvedValue(RESULT({
      created: 0, outcomes: { 'file:hello.md': 'batch_failed' }, failedBatches: [{ batch: 1, notes: 1, reason }],
    }))
    await toPreview(undefined, { onShow: vi.fn() })
    fireEvent.click(screen.getByRole('button', { name: IMPORT }))
    const dialog = await screen.findByRole('dialog', { name: 'Import not finished' }, { timeout: 10000 })
    expect(within(dialog).getByText(said)).toBeInTheDocument()
    expect(dialog).not.toHaveTextContent(/Nothing was/)
    expect(dialog).toHaveTextContent('Try again to finish it. Nothing is added twice.')
    expect(within(within(dialog).getByRole('region', { name: 'These may be missing' })).getByText('Hello')).toBeInTheDocument()
    expect(within(dialog).queryByRole('list', { name: 'By folder' })).toBeNull()
    expect(within(dialog).getByRole('button', { name: 'Try again' })).toBeEnabled()
  })
})

describe('the live charts put in from the report', () => {
  let notes
  let hold                                              // holds the next chart back until it is called
  const chartsIn = (id) => notes[id].bodyJson.content.filter((n) => n.type === 'widgetEmbed').map((n) => n.attrs.params.symbol)
  beforeEach(() => {
    const body = (text) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] })
    notes = { 'id-a': { id: 'id-a', updatedAt: 'r1', bodyJson: body('NVDA and AMD') }, 'id-b': { id: 'id-b', updatedAt: 'r1', bodyJson: body('PLTR') } }
    hold = null
    const names = { 'id-a': ['NVDA', 'AMD'], 'id-b': ['PLTR'] }
    vi.stubGlobal('fetch', vi.fn(async (url, opts = {}) => {
      const u = String(url)
      if (u.endsWith('/import/check')) return new Response(JSON.stringify({ existing: {} }))
      if (u.endsWith('/note-folders')) return new Response(JSON.stringify({ folders: [] }))
      if (u.endsWith('/enrichment/scan')) {
        const { noteIds } = JSON.parse(opts.body)
        return new Response(JSON.stringify({ candidates: noteIds.map((id) => ({ id, title: id, tickers: names[id] })), scanned: noteIds.length }))
      }
      const [, id, embeds] = /\/api\/j2\/notes\/(id-[ab])(\/embeds)?$/.exec(u) || []
      if (!id) return new Response(JSON.stringify({ ok: true }))
      if (embeds) {
        if (hold) await hold
        notes[id].bodyJson.content.push({ type: 'widgetEmbed', attrs: JSON.parse(opts.body).attrs })
      } else if (opts.method === 'PUT') notes[id].bodyJson = JSON.parse(opts.body).bodyJson
      return new Response(JSON.stringify({ note: notes[id] }))
    }))
    runImport.mockReset()
    runImport.mockResolvedValueOnce(RESULT({
      created: 1, outcomes: { 'file:a.md': 'created', 'file:b.md': 'batch_failed' }, importedNoteIds: ['id-a'],
      failedBatches: [{ batch: 2, notes: 1, reason: 'HTTP 503' }],
    })).mockResolvedValueOnce(RESULT({
      created: 1, skipped: 1, outcomes: { 'file:a.md': 'skipped', 'file:b.md': 'created' }, importedNoteIds: ['id-b'],
    }))
  })
  afterEach(() => vi.restoreAllMocks())

  // ⚰️ The report said "You can undo this until you close this window", and "Try the rest again" in that window threw
  // the Undo away.
  it('can still be undone after "Try the rest again", together with those of the second run', async () => {
    await toPreview([mdFile('a.md'), mdFile('b.md')])
    fireEvent.click(screen.getByRole('button', { name: IMPORT }))
    fireEvent.click(await screen.findByRole('button', { name: 'Add live charts' }, { timeout: 10000 }))
    await screen.findByRole('region', { name: 'Added 2 live charts to 1 note' })
    expect(chartsIn('id-a')).toEqual(['NVDA', 'AMD'])

    fireEvent.click(screen.getByRole('button', { name: 'Try the rest again' }))
    await screen.findByRole('dialog', { name: 'Import complete' }, { timeout: 10000 })
    expect(screen.getByRole('region', { name: 'Added 2 live charts to 1 note' })).toBeInTheDocument()
    expect(screen.getByTestId('enrich-undo-window')).toBeInTheDocument()

    fireEvent.click(await screen.findByRole('button', { name: 'Add live charts' }))
    await screen.findByRole('region', { name: 'Added 3 live charts to 2 notes' })
    expect(screen.queryByRole('button', { name: 'Add live charts' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }))
    await screen.findByText('Undone. The charts are out of your notes again.')
    expect([chartsIn('id-a'), chartsIn('id-b')]).toEqual([[], []])
  })

  it('while they are being put in, the import cannot be started again', async () => {
    let go
    hold = new Promise((resolve) => { go = resolve })
    await toPreview([mdFile('a.md'), mdFile('b.md')])
    fireEvent.click(screen.getByRole('button', { name: IMPORT }))
    fireEvent.click(await screen.findByRole('button', { name: 'Add live charts' }, { timeout: 10000 }))
    expect(await screen.findByText('Adding charts: 0 of 2…')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Try the rest again' })).toBeDisabled()
    go()
    await screen.findByRole('region', { name: 'Added 2 live charts to 1 note' })
    expect(screen.getByRole('button', { name: 'Try the rest again' })).toBeEnabled()
  })
})

describe('the verdict and the reasons, one rule each', () => {
  it('reportKind: stopped, done, partly, failed, unsure, nothing', () => {
    expect(reportKind({ stopped: true, outcomes: { a: 'batch_failed' } }, 3)).toBe('stopped')
    expect(reportKind({ outcomes: { a: 'created' }, failures: [], failedBatches: [] }, 1)).toBe('done')
    expect(reportKind({ outcomes: { a: 'created', b: 'failed' } }, 1)).toBe('partly')
    expect(reportKind({ outcomes: { a: 'batch_failed' } }, 0)).toBe('failed')
    expect(reportKind({ outcomes: {}, failures: [{ name: 'a' }] }, 0)).toBe('failed')
    expect(reportKind({ outcomes: { a: 'skipped' }, failures: [], failedBatches: [] }, 0)).toBe('nothing')
    expect(REPORT_TITLES.failed).toBe('Nothing was imported')
    // Only the server's own refusals say that nothing was saved. One group without an answer, and nobody knows.
    const after = (...reasons) => reportKind({ outcomes: { a: 'batch_failed' }, failedBatches: reasons.map((reason) => ({ reason })) }, 0)
    expect(['HTTP 400: no', 'HTTP 413', 'HTTP 429', 'HTTP 500', 'HTTP 503: the database is busy'].map((r) => after(r))).toEqual(Array(5).fill('failed'))
    expect(['the reply could not be read', 'Failed to fetch', '', 'HTTP 502', 'HTTP 504', 'HTTP 524'].map((r) => after(r))).toEqual(Array(6).fill('unsure'))
    expect(after('HTTP 503', 'Failed to fetch')).toBe('unsure')
  })

  it('whyNotSaved never repeats a code or a browser\'s own words; a refusal written for the member is kept', () => {
    expect(whyNotSaved('HTTP 401: Unauthorized')).toBe('You are signed out. Sign in, then try again.')
    expect(whyNotSaved('HTTP 413')).toBe('They are too large to send in one go. Import fewer files at a time.')
    expect(whyNotSaved('HTTP 429: slow down')).toBe('Too many requests at once. Wait a minute, then try again.')
    expect(whyNotSaved('HTTP 500: Internal Server Error')).toBe('The server could not save them just now.')
    expect(whyNotSaved('HTTP 400: This folder is full.')).toBe('This folder is full.')
    expect(whyNotSaved('HTTP 422')).toBe('The server did not accept them.')
    expect(whyNotSaved('the reply could not be read')).toMatch(/^They were sent, but the answer was lost/)
    for (const raw of ['Failed to fetch', 'TypeError: NetworkError', '', undefined]) {
      expect(whyNotSaved(raw)).toBe('The connection was lost while sending them.')
    }
  })
})
