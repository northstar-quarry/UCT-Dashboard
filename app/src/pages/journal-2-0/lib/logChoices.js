/** What "Log trade" offers this member, by what they said they trade. `open(kind)` is given 'position', 'trade', 'strategy' or 'import'. */
export function logChoices(settings, open) {
  const mode = settings?.tradingMode ?? 'both'
  return [
    mode !== 'options' && { label: 'Log open position', icon: 'equity', run: () => open('position') },
    mode !== 'options' && { label: 'Log closed trade', icon: 'journal', run: () => open('trade') },
    mode !== 'shares' && { label: 'Log option strategy', icon: 'scale', run: () => open('strategy') },
    mode !== 'options' && { label: 'Import a CSV file', icon: 'download', line: true, run: () => open('import') },
  ].filter(Boolean)
}
