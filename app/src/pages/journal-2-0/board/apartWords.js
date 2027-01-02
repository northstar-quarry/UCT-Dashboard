/** "Recent trades keeps its own dates.", or '' when all follow the board's. */
export function apartWords(names) {
  const said = names.length > 3 ? [...names.slice(0, 2), `${names.length - 2} more`] : names
  return !said.length ? '' : said.length === 1 ? `${said[0]} keeps its own dates.` : `${said.slice(0, -1).join(', ')} and ${said.at(-1)} keep their own dates.`
}
