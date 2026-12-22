import { useEffect, useRef, useState } from 'react'
import { api } from '../api'
import type { ChatMessage } from '../api'

const ACTION_LABELS: Record<string, string> = {
  create_fast_job: 'Cut a fast reel',
  qc_check: 'Run QC on latest final',
}

function describeAction(a: { type: string; options?: Record<string, unknown> }): string {
  if (a.type === 'create_fast_job' && a.options) {
    const o = a.options
    const bits = [`${o.duration_s}s`, `pace ${o.pace}`, `music: ${o.music_mode}`]
    return `${ACTION_LABELS.create_fast_job} (${bits.join(', ')})`
  }
  return ACTION_LABELS[a.type] ?? a.type
}

export default function ChatPanel({
  projectId,
  onJobCreated,
  providerId,
}: {
  projectId: string
  onJobCreated: () => void
  providerId?: string | null
}) {
  const [messages, setMessages] = useState<ChatMessage[]>([])
  const [input, setInput] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const boxRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    api.chatHistory(projectId).then((b) => setMessages(b.messages)).catch(() => {})
  }, [projectId])

  useEffect(() => {
    requestAnimationFrame(() => {
      if (boxRef.current) boxRef.current.scrollTop = boxRef.current.scrollHeight
    })
  }, [messages])

  async function send(e: React.FormEvent) {
    e.preventDefault()
    if (!input.trim() || sending) return
    setSending(true)
    setError('')
    const optimistic: ChatMessage = {
      id: `tmp-${Date.now()}`,
      role: 'user',
      content: input.trim(),
      actions: [],
      question: null,
      status: 'none',
      warnings: [],
      created_at: new Date().toISOString(),
    }
    setMessages((prev) => [...prev, optimistic])
    setInput('')
    try {
      const reply = await api.chat(projectId, optimistic.content, providerId)
      setMessages((prev) => [...prev.filter((m) => m.id !== optimistic.id), reply])
    } catch (e: any) {
      setMessages((prev) => prev.filter((m) => m.id !== optimistic.id))
      setError(e.message)
    } finally {
      setSending(false)
    }
  }

  async function execute(m: ChatMessage) {
    setError('')
    try {
      await api.executeChatActions(m.id)
      setMessages((prev) => prev.map((x) => (x.id === m.id ? { ...x, status: 'executed' } : x)))
      onJobCreated()
    } catch (e: any) {
      setError(e.message)
    }
  }

  async function dismiss(m: ChatMessage) {
    setError('')
    try {
      await api.dismissChatActions(m.id)
      setMessages((prev) => prev.map((x) => (x.id === m.id ? { ...x, status: 'dismissed' } : x)))
    } catch (e: any) {
      setError(e.message)
    }
  }

  return (
    <div className="chat-panel">
      <div className="chat-box" ref={boxRef} aria-live="polite">
        {messages.length === 0 && (
          <p className="muted">
            Ask for a reel in plain words, e.g. “cut a 30s fast reel from this ride, the music is commercial”.
            The assistant proposes an action; you confirm it.
          </p>
        )}
        {messages.map((m) => (
          <div key={m.id} className={`chat-msg chat-${m.role}`}>
            <div className="chat-content">{m.content}</div>
            {m.warnings.length > 0 && (
              <ul className="chat-warnings">
                {m.warnings.map((w, i) => (
                  <li key={i}>{w}</li>
                ))}
              </ul>
            )}
            {m.actions.length > 0 && (
              <div className="chat-actions">
                {m.status === 'proposed' ? (
                  <>
                    <span className="badge badge-running">proposed: {describeAction(m.actions[0])}</span>
                    <button className="secondary" onClick={() => dismiss(m)}>
                      Dismiss
                    </button>
                    <button onClick={() => execute(m)}>Run this</button>
                  </>
                ) : (
                  <span className={`badge badge-${m.status === 'executed' ? 'succeeded' : ''}`}>
                    {m.status}: {describeAction(m.actions[0])}
                  </span>
                )}
              </div>
            )}
          </div>
        ))}
      </div>
      {error && <p className="error">{error}</p>}
      <form className="row" onSubmit={send}>
        <input
          placeholder="Ask the Director…"
          value={input}
          onChange={(e) => setInput(e.target.value)}
        />
        <button disabled={sending || !input.trim()}>{sending ? 'Thinking…' : 'Send'}</button>
      </form>
    </div>
  )
}
