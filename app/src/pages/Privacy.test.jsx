import { renderWithProviders, screen } from '../test-utils'
import Privacy from './Privacy'

// The policy names every service provider member data actually reaches. Each
// entry below was traced to a live code path on 2026-09-23 (Ask Notebook and
// Compass -> Anthropic; dictation, voice and voice-history search -> OpenAI;
// Compass web research -> Perplexity; broker sync -> SnapTrade; auth.db
// backups -> Cloudflare R2). A provider added in code without a line here is a
// disclosure gap; a line removed here is one too.

const PROVIDERS = ['Stripe', 'Resend', 'Railway', 'Cloudflare', 'Anthropic', 'OpenAI', 'Perplexity', 'SnapTrade']

test('names every service provider that receives member data', () => {
  renderWithProviders(<Privacy />)
  for (const name of PROVIDERS) {
    expect(screen.getAllByText(name, { selector: 'strong' }).length).toBeGreaterThan(0)
  }
})

test('says what each AI provider receives, not just that it exists', () => {
  renderWithProviders(<Privacy />)
  expect(screen.getByText(/is sent to Anthropic to produce the answer/)).toBeInTheDocument()
  expect(screen.getByText(/The audio or text involved is sent to OpenAI/)).toBeInTheDocument()
  expect(screen.getByText(/the research question is sent to Perplexity/)).toBeInTheDocument()
  // AI Search also sends the member's question to Perplexity
  // (ai_search_agent.py web_search -> perplexity_search.web_search).
  expect(screen.getByText(/When you use AI Search/)).toBeInTheDocument()
})

test('the owner-approved wave-7 lines are present (legal sign-off 2026-09-25, items L6 and L8)', () => {
  const { container } = renderWithProviders(<Privacy />)
  const text = container.textContent
  // Email-in: Cloudflare Email Routing + a Worker receive the member's mail
  // (docs/notebook/email-in-setup.md §1). The drafted clause "handles those
  // messages only to deliver them to UCT" was dropped: no Cloudflare document
  // we could find says it, so the page must not claim it.
  expect(text).toMatch(/if you use your Notebook email address, receiving those emails and passing them\s+to us \(Cloudflare Email Routing and Workers\)/)
  expect(text).not.toMatch(/only to deliver them to UCT/)
  // Writing help sends the selected text to Anthropic (writing_help.py reads
  // note_ask._SYNTH_MODEL), the same vendor and data class as Ask Notebook.
  // 2026-10-09: voice-note summaries (notebook_voice_notes.py -> writing help's client) join the
  // Anthropic list when NOTEBOOK_VOICE_NOTES_ENABLED is armed.
  expect(text).toMatch(/including Ask Notebook,\s+writing help in the Notebook, voice-note summaries, Compass coaching/)
})

test('owner ruling 2026-10-09: published vendor terms, said plainly, before meaning search and voice notes arm', () => {
  const { container } = renderWithProviders(<Privacy />)
  const text = container.textContent.replace(/\s+/g, ' ')
  // Meaning search sends note text to OpenAI (note_semantic.py, text-embedding-3-small).
  expect(text).toMatch(/searching your notes by meaning: the text of your notes is sent to OpenAI/)
  // Voice notes: Whisper transcription of recorded or uploaded audio; the audio never lands in a note.
  expect(text).toMatch(/the voice notes you record or upload/)
  expect(text).toMatch(/held on our servers only until it is transcribed, and is never stored in your notes/)
  // No zero-retention claim: the owner chose the published terms over written ZDR letters.
  expect(text).toMatch(/do not have a separate zero-data-retention agreement with either company/)
  expect(text).not.toMatch(/zero[- ]retention (agreement|commitment) (with|from) (Anthropic|OpenAI)/i)
})

test('owner ruling 2026-10-09: activity data is kept for 1 year, then deleted (api/services/activity_retention.py)', () => {
  const { container } = renderWithProviders(<Privacy />)
  const text = container.textContent.replace(/\s+/g, ' ')
  expect(text).toMatch(/kept for 1 year for security and support, then deleted automatically/)
  expect(text).toMatch(/including the IP address of the request/)
})

test('community sharing names everything another member can see', () => {
  const { container } = renderWithProviders(<Privacy />)
  const text = container.textContent
  // journal_two/community.py shares each trade's and position's notes, and
  // _display_name falls back to the part of the email before the @.
  expect(text).toMatch(/including the notes you wrote on them/)
  expect(text).toMatch(/the part of your email address before the @/)
})

test('publish-to-web is disclosed in the owner-approved words (L4, 2026-09-25; last clause per I-4, 2026-09-26), em dash and all', () => {
  const { container } = renderWithProviders(<Privacy />)
  // Owner legal sign-off L4: this sentence VERBATIM, in section 4, after the share-links item.
  // ⚰️ Its last clause said "…or market data such as charts and financial figures" -- untrue once
  // the P-7 correction let FMP and Finnhub figures show on public pages (wave 8 final review
  // I-4); the owner settled it 2026-09-26 on the text below (option A).
  const VERBATIM = 'Published notes and folders — where available, if you publish a note or folder to '
    + 'the web, anyone with its address can read it without signing in until you unpublish it. '
    + 'Published pages ask search engines not to index them, and they do not show your account, '
    + 'your other notes, file attachments, or market data such as price charts; company figures '
    + 'you add to a note may appear.'
  const items = [...container.querySelectorAll('li')].map((li) => li.textContent.replace(/\s+/g, ' ').trim())
  const at = items.indexOf(VERBATIM)
  expect(at, `the published-pages item is not rendered verbatim:\n${items.join('\n')}`).toBeGreaterThan(-1)
  expect(items[at]).toContain('—')                                   // an EM dash, not a hyphen
  expect(items[at - 1]).toMatch(/^Note share links —/)               // right after the share-links item
  // ...and inside section 4's own list.
  const heading = [...container.querySelectorAll('h2')].find((h) => h.textContent === '4. Sharing You Control')
  const sectionItems = [...(heading?.nextElementSibling?.querySelectorAll('li') || [])]
    .map((li) => li.textContent.replace(/\s+/g, ' ').trim())
  expect(sectionItems).toContain(VERBATIM)
})

test('deleted notes: the Trash window is stated, not "until you delete it"', () => {
  const { container } = renderWithProviders(<Privacy />)
  const text = container.textContent
  // notes.py TRASH_RETENTION_DAYS = 30; the editor says the same to the member.
  expect(text).toMatch(/goes to Trash, where you can restore it for 30 days/)
})

test('never claims activity data is anonymous — page views are stored per account', () => {
  const { container } = renderWithProviders(<Privacy />)
  const text = container.textContent
  // auth_db.page_views carries user_id and activity_log carries ip_address, so
  // the March 2026 wording ("not tied to your identity") was false.
  expect(text).not.toMatch(/not tied to your identity/i)
  expect(text).not.toMatch(/anonymized usage data/i)
  expect(screen.getByText(/These records are linked to your account/)).toBeInTheDocument()
})

test('states how long deleted data can survive in backups', () => {
  renderWithProviders(<Privacy />)
  // 14 since PR #5762 (the backups keep 14 days: store_backup.RETAIN, J2_ATTACHMENT_BACKUP_RETAIN_DAYS); this
  // line still said 7 and was red on master. DeleteAccountInfo.test.jsx holds the number to the code.
  expect(screen.getByText(/can remain in those\s+copies for up to 14 days/)).toBeInTheDocument()
  expect(screen.getByText(/a backup that is restored deletes deleted accounts again before it is used/))
    .toBeInTheDocument()
})

test('covers the Browser Capture extension — the Chrome Web Store listing points here', () => {
  renderWithProviders(<Privacy />)
  expect(screen.getByRole('heading', { name: 'Browser Capture Extension' })).toBeInTheDocument()
  expect(screen.getByText(/It does not read the rest of the page, your browsing history/)).toBeInTheDocument()
})

test('discloses the Notebook working copy kept on the device', () => {
  renderWithProviders(<Privacy />)
  expect(screen.getByText(/keeps a working copy in your browser's\s+local storage on your device/)).toBeInTheDocument()
})

test('says AI features ask first, and where to turn them off (App Store 5.1.2(i), lane I3)', async () => {
  // The Settings path is DERIVED from the card's own title and the section's own label, so renaming either
  // without updating the policy turns this red.
  const { TITLE } = await import('./settings/AiConsentCard')
  const { container } = renderWithProviders(<Privacy />)
  const text = container.textContent.replace(/\s+/g, ' ')
  expect(text).toMatch(/until you say yes: the first time you use an AI or voice feature/)
  expect(text).toContain(`Settings > Privacy & data > ${TITLE}`)
})

test('covers desktop crash reports: what a minidump holds, that Sentry gets it, and the opt-out (uct-desktop 0.1.24)', () => {
  // uct-desktop src/main/crash-reports.ts: Electron's crashReporter uploads the Crashpad minidump to the website's
  // Sentry project with only release, environment and client=desktop of ours; "Send crash reports" (Help menu and
  // tray, menu.ts::crashReportsItem) turns it off, and the dumps then stay on the PC.
  const { container } = renderWithProviders(<Privacy />)
  const text = container.textContent.replace(/\s+/g, ' ')
  expect(screen.getByRole('heading', { name: 'Desktop App Crash Reports' })).toBeInTheDocument()
  expect(text).toMatch(/the app sends a crash report to Sentry/)
  expect(text).toMatch(/the crashed process's thread stacks/)
  expect(text).toMatch(/it can contain fragments of what that process was handling/)
  expect(text).toMatch(/turn off Send crash reports in the app's Help menu or its tray menu/)
  expect(text).toMatch(/Sentry — error monitoring: crash reports from the iPhone, iPad and Android apps and the desktop app/)
})

test('covers desktop health events: exactly the fields the app sends, the hashed install ID and the 90 days', () => {
  // uct-desktop src/main/telemetry.ts QueuedEvent = { event, shell_version, os, error_code?, install, ts }, POSTed to
  // /api/desktop/event with credentials 'omit'; api/services/desktop_events.py stores the install id only as a salted
  // hash (install_hash) and prunes rows after RETENTION_DAYS = 90. Its only off switch is the server's kill switch:
  // the member's "Send crash reports" toggle gates crash uploads only (index.ts crashUploads).
  const { container } = renderWithProviders(<Privacy />)
  const text = container.textContent.replace(/\s+/g, ' ')
  expect(screen.getByRole('heading', { name: 'Desktop App Health Events' })).toBeInTheDocument()
  expect(text).toMatch(/Each event holds only the event's name, an error code from a fixed list where there is one \(such as the kind of network error\), the app version, your operating system and its version number, the time, and a random install ID created by the app/)
  expect(text).toMatch(/We store the install ID only in scrambled \(hashed\) form/)
  expect(text).toMatch(/we delete these events after 90 days/)
  expect(text).toMatch(/Turning off Send crash reports does not stop these events/)
})

test('covers reports sent from the Help menu: what goes, the picture, the recording, who sees it and how long it is kept', () => {
  // Each line traced to code on 2026-12-26: components/help/reportContext.js and reportCopy.js (what is sent, and
  // what is never sent apart from a picture or a recording), help/shot/shotMask.js (what a picture always covers),
  // help/recording/* (one tab, 30 seconds, no sound, amounts covered unless switched off),
  // api/services/support_attachments.py and support_recordings.py (180 days after the conversation closed),
  // api/services/discord_reports.py (180 days after it was handled, 545 days at most), support_notices.py (the
  // staff notice: a first name and the first line, no email address), support_handoff.py (what developers see).
  const { container } = renderWithProviders(<Privacy />)
  const text = container.textContent.replace(/\s+/g, ' ')
  expect(screen.getByRole('heading', { name: 'Reports You Send' })).toBeInTheDocument()
  expect(text).toMatch(/includes what its "What we send" list shows before you send it: the page, symbol and timeframe, your app version and browser, your account, the last few pages you opened and any requests that failed/)
  expect(text).toMatch(/Apart from a picture or a recording you choose to add, nothing from your notes, amounts, watchlist names or passwords is sent/)
  expect(text).toMatch(/A picture of the page is included only if you add one/)
  expect(text).toMatch(/Email addresses, account numbers and password fields are always covered/)
  expect(text).toMatch(/A screen recording is included only if you add one\. It records the browser tab you are on for up to 30 seconds, with no sound/)
  expect(text).toMatch(/Nothing is recorded until you press Start and your browser asks you to share the tab, and you watch it before it is sent/)
  expect(text).toMatch(/Everything else on the page, such as text and email addresses, is recorded as you see it/)
  expect(text).toMatch(/they see its number, type and page details, not your name, email address, picture, recording or the words you wrote/)
  expect(text).toMatch(/a short notice with your first name and the first line of your message is posted there; your email address is not included/)
  expect(text).toMatch(/our chart command or our report command in a Discord server, Discord also sends us your Discord ID and what you typed/)
  expect(text).toMatch(/A report sent through Discord is not linked to an app account/)
  // (2026-12-28: a picture the team attaches under a reply is deleted by the same clock, support_attachments.sweep_expired)
  expect(text).toMatch(/Report pictures, recordings and pictures in our replies — deleted 180 days after the conversation they belong to is closed/)
  expect(text).toMatch(/Reports sent through Discord are deleted 180 days after we handle them and are never kept longer than 545 days/)
})
