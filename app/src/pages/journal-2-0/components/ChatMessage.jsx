/**
 * Per-role message renderer.
 *
 * Props:
 *   message: { id, role, content, tool_calls?, tool_results?, metadata? }
 *   toolResults?: object   // { [tool_call_id]: {tool_call_id, result} }
 *   toolSummaries?: object // { [tool_call_id]: string }
 */
import { renderMarkdown } from '../lib/coachMarkdown'
import ChatToolChip from './ChatToolChip'
import UIcon from '../../../components/ui/UIcon'
import styles from './CoachWriting.module.css'

import { cardText } from '../lib/compassCardText'

export default function ChatMessage({ message, toolResults = {}, toolSummaries = {} }) {
  const role = message.role
  if (role === 'tool') return null   // tool rows render inside the assistant message via chips
  if (role === 'summary') {
    return (
      <div style={{
        margin: '10px 0', padding: '8px 14px', fontSize: 12, fontStyle: 'italic',
        background: 'rgba(255,255,255,0.03)', borderLeft: '3px solid var(--border)',
        color: 'var(--text-muted)',
      }}>
        Compass's memory of earlier: {message.content}
      </div>
    )
  }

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
          <div style={{ marginTop: 6 }}>
            {message.tool_calls.map((tc) => (
              <ChatToolChip
                key={tc.id}
                toolCall={tc}
                toolResult={toolResults[tc.id]}
                summary={toolSummaries[tc.id]}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  )
}
