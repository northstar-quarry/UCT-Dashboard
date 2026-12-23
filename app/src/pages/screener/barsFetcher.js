// The benchmark's bars for the formula builder (SPY_WINDOW, ScreensManager.jsx). One reader for that address, because
// everyone who asks for it shares one cached answer.
export const barsFetcher = (url) => fetch(url, { credentials: 'include' })
  .then((r) => (r.ok ? r.json() : null))
  .then((b) => (b && Array.isArray(b.bars) ? b.bars : null))
