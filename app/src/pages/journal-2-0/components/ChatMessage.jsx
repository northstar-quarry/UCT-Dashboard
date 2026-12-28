/**
 * One message of the chat: the member's words, Compass's answer with what it looked at, or the short memory of what was
 * said before.
 *
 * Props:
 *   message: { id, role, content, tool_calls?, tool_results?, metadata? }
 *   toolResults?: object   // { [tool_call_id]: {tool_call_id, result} }
 *   toolSummaries?: object // { [tool_call_id]: string }
 */
import { renderInline, renderMarkdown } from '../lib/coachMarkdown'
import ChatToolChips from './ChatToolChip'
import UIcon from '../../../components/ui/UIcon'
import styles from './CoachWriting.module.css'

import { cardText } from '../lib/compassCardText'

export default function ChatMessage({ message, toolResults = {}, toolSummaries = {} }) {
  const role = message.role
  if (role === 'tool') return null   // its results are shown by the answer that asked for them
  if (role === 'summary') return <p className={styles.earlier}>What you talked about before: {renderInline(message.content)}</p>

  const mine = role === 'user'
  const flagged = message.metadata?.audit_passed === false
  return (
    <div className={mine ? styles.mine : styles.theirs}>
      <div className={styles.bubble}>
        {role === 'assistant' && (
          <div className={styles.from}>
            <UIcon name="compass" size={12} gold={false} />Compass
            {flagged && <span className={styles.unsure}>Some claims unverified</span>}
          </div>
        )}
        {message.content && (
          <div>{renderMarkdown(cardText(message))}</div>
        )}
        {Array.isArray(message.tool_calls) && message.tool_calls.length > 0 && (
          <ChatToolChips calls={message.tool_calls} results={toolResults} summaries={toolSummaries} />
        )}
      </div>
    </div>
  )
}
