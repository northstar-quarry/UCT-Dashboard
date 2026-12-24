// app/src/components/a11y/PrivacyShareNote.jsx
//
// What an image export or a file download of the member's own money shows instead of its buttons while privacy mode
// is on (lib/privacyMode.js). A picture or a file leaves the screen, so the CSS mask cannot follow it: the export is
// held, and this says why and how to get it back. Used by the day, month, trade and Edge Score image cards and the tax
// centre's CSV. Rail: components/a11y/privacyCensus.test.jsx (every export site renders it).
export const PRIVACY_SHARE_NOTE = 'Privacy mode is on, so images and files with your amounts are held. Turn it off to save or share.'

export default function PrivacyShareNote({ className = '' }) {
  return (
    <span className={className} role="note" data-testid="privacy-share-note" style={{ color: 'var(--text-muted)' }}>
      {PRIVACY_SHARE_NOTE}
    </span>
  )
}
