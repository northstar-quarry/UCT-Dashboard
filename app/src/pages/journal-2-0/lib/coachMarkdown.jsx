/**
 * The small markdown Compass writes, shared by the weekly review and the day recap (CoachPiece), the chat (ChatMessage)
 * and what it knows about the member (compass/KnowsYou): headings, `- ` bullets, `1.` numbered lists, `> ` quotes, a table
 * where the member asked for one, paragraphs, **bold**, *emphasis* and `code`. A rule (`---`) only ends what is above it. A
 * link is its words and, where it leads outside, the address behind them. A code inside the words is written as the words it
 * stands for ("early_exit" is "early exit"), and dollars carry the privacy mask.
 *
 * It reads LINE by line. A weekly review puts its list right under its heading, with no empty line between ("## Risk",
 * then "- Max daily drawdown"); read by empty-line blocks, the whole list became one long heading.
 */
import PrivateDollars from '../../../components/a11y/PrivateDollars'
import styles from '../components/CoachWriting.module.css'
import tagWords from './tagWords'

const UNDER_HEAD = /^\|[\s:|-]*$/                       // the line of dashes under a table's head
const cellsOf = (line) => line.replace(/^\||\|\s*$/g, '').split('|').map((c) => c.trim())
const NUMBER = /^(?:[-+\u2212]?\$?\d[\d.,]*(?: ?[%RxkM])?|[-\u2013\u2014]?)$/
const TICK = /^\[[ xX]?\] +/                           // "- [ ] Wait": a list to tick, written as a list

/** A table: its first line names the columns, and a column of numbers stands to the right. */
function table(lines, key) {
  const [head, ...rows] = lines.filter((l) => !UNDER_HEAD.test(l)).map(cellsOf)
  if (!head) return null
  const right = head.map((_, i) => (i > 0 && rows.every((r) => NUMBER.test((r[i] || '').replace(/\*/g, ''))) ? '' : undefined))
  return (
    <div key={key} className={styles.tableBox}>
      <table className={styles.table} aria-label={head.join(', ').replace(/[*`]/g, '')}>
        <thead><tr>{head.map((c, i) => <th key={i} scope="col" data-right={right[i]}>{renderInline(c)}</th>)}</tr></thead>
        <tbody>
          {rows.map((r, n) => (
            <tr key={n}>{head.map((_, i) => (i ? <td key={i} data-right={right[i]}>{renderInline(r[i])}</td> : <th key={i} scope="row">{renderInline(r[i])}</th>))}</tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

export function renderMarkdown(md) {
  if (!md) return []
  const out = []
  let para = [], items = [], quote = [], rows = [], from = 0      // `from`: a numbered list's first number, 0 for bullets
  let block = null                                                // the lines between two ``` marks, as they were written
  const endBlock = () => { if (block?.length) out.push(<pre key={out.length} className={styles.pre}><PrivateDollars text={block.join('\n')} /></pre>) }
  const close = () => {
    if (para.length) out.push(<p key={out.length} className={styles.p}>{renderInline(para.join('\n'))}</p>)
    if (quote.length) out.push(<blockquote key={out.length} className={styles.quote}>{renderInline(quote.join('\n'))}</blockquote>)
    if (items.length) {
      const L = from ? 'ol' : 'ul'
      out.push(<L key={out.length} className={styles.list} start={from || undefined}>{items.map((t, i) => <li key={i}>{renderInline(t)}</li>)}</L>)
    }
    if (rows.length) out.push(table(rows, out.length))
    para = []; items = []; quote = []; rows = []
  }
  for (const raw of String(md).split('\n')) {
    const line = raw.trim()
    if (line.startsWith('```')) { close(); endBlock(); block = block ? null : []; continue }
    if (block) { block.push(raw); continue }
    if (line[0] === '|') { if (!rows.length) close(); rows.push(line); continue }
    if (rows.length) close()
    const head = /^(#{1,6}) +(.+)$/.exec(line)
    const item = /^(?:[-*•]|(\d{1,2})[.)]) +(.+)$/.exec(line)
    const said = /^> ?(.*)$/.exec(line)
    const n = Number(item?.[1]) || 0
    if (!line || /^[-*_]{3,}$/.test(line)) close()
    else if (head) {
      close()
      const H = `h${Math.min(head[1].length, 3)}`
      out.push(<H key={out.length} className={styles[H]}>{renderInline(head[2])}</H>)
    } else if (said) {
      if (!quote.length) close()
      if (said[1]) quote.push(said[1])
    } else if (item && !(para.length && n > 1)) {            // "...kept\n9. Then" is a sentence, not item nine
      if (para.length || quote.length || (items.length && !from !== !n)) close()
      if (!items.length) from = n
      items.push(item[2].replace(TICK, ''))
    } else if (items.length) items[items.length - 1] += ` ${line}`      // a bullet written over two lines
    else if (quote.length) quote.push(line)
    else para.push(line)
  }
  close()
  endBlock()
  return out
}

// `**x**`, then `x` in backticks, then *x* and _x_ (an underscore inside a word is not emphasis).
const MARK = /\*\*(.+?)\*\*(?!\*)|`([^`]+)`|\*([^\s*](?:[^*]*[^\s*])?)\*|\b_([^\s_](?:[^_]*[^\s_])?)_\b/g

const LINK = /\[([^\]\n]+)\]\(([^()\s]+)\)/g
const ESCAPED = /\\([\\`*_{}[\]()#+.!$%&~|<>-])/g        // "early\_exit", "\$40": the mark, without its backslash
const linkWords = (text) => text.replace(ESCAPED, '$1').replace(LINK, (_, words, to) => (/^https?:/.test(to) && to !== words ? `${words} (${to})` : words))

/** The words of one line, with what is marked in them. */
export function renderInline(text) {
  const all = codeWords(linkWords(String(text ?? '')))
  const parts = []
  let at = 0
  for (const m of all.matchAll(MARK)) {
    const [whole, bold, code, star, under] = m
    if (star && /\w/.test(all[m.index - 1] || '')) continue            // "2*3*4" is a sum
    if (m.index > at) parts.push(<PrivateDollars key={at} text={all.slice(at, m.index)} />)
    const key = m.index + 0.5
    if (bold) parts.push(<strong key={key}>{renderInline(bold)}</strong>)
    else if (code) parts.push(<code key={key} className={styles.code}><PrivateDollars text={code} /></code>)
    else parts.push(<em key={key}>{renderInline(star || under)}</em>)
    at = m.index + whole.length
  }
  if (at < all.length) parts.push(<PrivateDollars key={at} text={all.slice(at)} />)
  return parts
}

/** A code the server keeps ("early_exit", "fomo_entry") as words, with a capital only where a sentence starts. */
export function codeWords(text) {
  return text.replace(/\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/g, (code, at) => {
    const words = tagWords(code)
    return !/^[\s*`"'(]*$/.test(text.slice(0, at)) && !/^[A-Z]{2}/.test(words) ? words.charAt(0).toLowerCase() + words.slice(1) : words
  })
}

/** The same text without its marks: to copy, or to be read aloud. */
export function plainWords(md) {
  return codeWords(linkWords(String(md ?? ''))).split('\n')
    .filter((line) => !/^\s*(?:[-*_]{3,}|```.*)\s*$/.test(line) && !UNDER_HEAD.test(line.trim()))
    .map((line) => (line.trim()[0] === '|' ? cellsOf(line.trim()).join(', ') : line
      .replace(/^\s*#{1,6} +|^\s*> ?/, '').replace(/^\s*\*(?= )/, '-').replace(/^(\s*- )\[[ xX]?\] +/, '$1')))
    .join('\n').replace(MARK, (whole, bold, code, star, under) => bold || code || star || under)
}
