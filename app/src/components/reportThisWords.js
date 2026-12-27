// The words of the quiet "Report this" link (components/ReportThis.jsx). Their own file so the component file
// exports a component only.
export const REPORT_THIS_LABEL = 'Report this'
/** Where the link goes by itself on a page with no Help host to open the panel (the crash screen's own fallback). */
export const REPORT_THIS_HREF = '/support?view=new'
/** How much of a sentence goes in the box. */
const SAID_MAX = 240

/** What goes in the box: the sentence the member was shown, as the start of their own words. '' when there is none.
 *  Pass the member-facing line the page drew, never a caught error's own text. */
export function reportWords(said) {
  const line = String(said ?? '').replace(/\s+/g, ' ').trim().slice(0, SAID_MAX)
  return line ? `I got this message: "${line}" ` : ''
}
