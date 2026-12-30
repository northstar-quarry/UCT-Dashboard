// A short marker for a number computed on the default account size (Round B fix 2, finding 9).
// The server says when the size is the default (settings.accountSizeIsDefault); the hover text is
// the server's own sentence (default_size_sentence), read from the one pinned client copy (R2-3).
import { DEFAULT_SIZE_SENTENCE } from '../../lib/accountSize'

// `on`: for a number that rests on more than one account's size (lib/accountSize.js sizeOfAccounts says whether one is the default).
export default function DefaultSizeMarker({ settings, on = settings?.accountSizeIsDefault === true, style }) {
  if (!on) return null
  return (
    <span
      data-testid="default-size-marker"
      title={DEFAULT_SIZE_SENTENCE}
      style={{ fontSize: 12, color: 'var(--text-muted)', borderBottom: '1px dotted currentColor', cursor: 'help', whiteSpace: 'nowrap', ...style }}
    >
      Default size
    </span>
  )
}
