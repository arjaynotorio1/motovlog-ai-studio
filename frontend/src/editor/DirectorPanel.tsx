import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../api'
import type { ChatAction, ChatMessage, Provider } from '../api'

const STORAGE_KEY = 'studio.agent.provider'

const SUGGESTION_ICONS = ['✂', '✦', '♫', 'T', '⇄', '◐']

type LocalMessage = ChatMessage & { failed?: boolean }

function fmtClockTime(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  } catch {
    return ''
  }
}

function describeAction(a: ChatAction): string {
  if (a.type === 'create_fast_job' && a.options) {
    const o = a.options as Record<string, unknown>
    const bits = [`${o.duration_s}s`, `pace ${o.pace}`, `music: ${o.music_mode}`]
    if (o.music_file) bits.push(String(o.music_file))
    return `Cut a fast reel (${bits.join(', ')})`
  }
  if (a.type === 'qc_check') return 'Run QC on the latest final'
  return a.type
}

function RobotBadge({ small }: { small?: boolean }) {
  return (
    <span className={`nle-bot ${small ? 'small' : ''}`} aria-hidden="true">
      <svg viewBox="0 0 20 20" width={small ? 14 : 17} height={small ? 14 : 17} fill="none" stroke="currentColor" strokeWidth="1.5">
        <rect x="3.5" y="6" width="13" height="9" rx="2.5" />
        <circle cx="7.5" cy="10.2" r="1.1" fill="currentColor" stroke="none" />
        <circle cx="12.5" cy="10.2" r="1.1" fill="currentColor" stroke="none" />
        <path d="M10 3v3M7 17.4h6" strokeLinecap="round" />
      </svg>
    </span>
  )
}

export default function DirectorPanel({
  projectId,
  cursor,
  targetDuration,
  onPlanChanged,
  onUndo,
  onJobCreated,
}: {
  projectId: string
  cursor: number
  targetDuration: number
  onPlanChanged: () => void
  onUndo: () => void
  onJobCreated: () => void
}) {
  const [providers, setProviders] = useState<Provider[] | null>(null)
  const [selectedId, setSelectedId] = useState<string>(() => {
    try {
      return window.localStorage.getItem(STORAGE_KEY) ?? ''
    } catch {
      return ''
    }
  })
  const [messages, setMessages] = useState<LocalMessage[]>([])
  const [input, setInput] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const boxRef = useRef<HTMLDivElement | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const inputValueRef = useRef('')
  inputValueRef.current = input

  useEffect(() => {
    let alive = true
    const load = async () => {
      try {
        const b = await api.listProviders()
        if (alive) setProviders(b.providers)
      } catch {
        if (alive) setProviders([])
      }
    }
    load()
    const t = setInterval(load, 30000)
    return () => {
      alive = false
      clearInterval(t)
    }
  }, [])

  useEffect(() => {
    let alive = true
    api
      .chatHistory(projectId)
      .then((b) => {
        if (alive) setMessages(b.messages)
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [projectId])

  useEffect(() => {
    requestAnimationFrame(() => {
      if (boxRef.current) boxRef.current.scrollTop = boxRef.current.scrollHeight
    })
  }, [messages, sending])

  const usable = (providers ?? []).filter((p) => p.enabled && p.api_key_set)
  const selected = usable.find((p) => p.id === selectedId) ?? usable[0] ?? null

  useEffect(() => {
    if (providers === null || usable.length === 0) return
    if (!usable.some((p) => p.id === selectedId)) setSelectedId(usable[0].id)
  }, [providers, selectedId]) // eslint-disable-line react-hooks/exhaustive-deps

  function pickProvider(id: string) {
    setSelectedId(id)
    try {
      window.localStorage.setItem(STORAGE_KEY, id)
    } catch {
      /* ignore */
    }
  }

  async function sendText(raw: string) {
    const text = raw.trim()
    if (!text || sending) return
    setSending(true)
    setError('')
    const optimistic: LocalMessage = {
      id: `tmp-${Date.now()}`,
      role: 'user',
      content: text,
      actions: [],
      question: null,
      status: 'none',
      warnings: [],
      created_at: new Date().toISOString(),
    }
    setMessages((prev) => [...prev, optimistic])
    setInput('')
    try {
      const reply = await api.chat(projectId, text, selected?.id ?? null)
      setMessages((prev) => [...prev, reply])
      const changedTimeline = reply.actions.some(
        (a) => a.type === 'edit_timeline' && (a.applied || a.revision),
      )
      if (changedTimeline) onPlanChanged()
    } catch (e: any) {
      setMessages((prev) => prev.map((m) => (m.id === optimistic.id ? { ...m, failed: true } : m)))
      setError(e.message || 'Request failed')
      setInput(text)
    } finally {
      setSending(false)
    }
  }

  function submit(e: React.FormEvent) {
    e.preventDefault()
    sendText(input)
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

  function pickSuggestion(text: string) {
    setInput(text)
    inputRef.current?.focus()
  }

  const suggestions = [
    `Tighten the edit to ${Math.max(5, Math.round(targetDuration || 30))} seconds`,
    'Add a title intro',
    'Add background music',
    'Apply a cinematic color grade',
    'Trim the first clip',
  ]

  return (
    <aside className="nle-right" aria-label="AI Director chat">
      <div className="nle-chat-head">
        <RobotBadge />
        <span className="nle-chat-title">AI AGENT CHAT</span>
        <span className={`nle-status ${selected ? 'ok' : 'warn'}`}>
          <span className={`dot ${selected ? 'dot-ok' : ''}`} />
          {selected ? 'Online' : 'Offline'}
        </span>
      </div>

      <div className="nle-director-card">
        <RobotBadge />
        <div className="nle-director-main">
          <span className="nle-director-name">AI Director</span>
          <span className="nle-muted nle-tiny">Your motovlog production assistant</span>
        </div>
        {usable.length > 1 ? (
          <select
            className="nle-provider-select"
            aria-label="Provider for the Director chat"
            value={selected?.id ?? ''}
            onChange={(e) => pickProvider(e.target.value)}
          >
            {usable.map((p) => (
              <option key={p.id} value={p.id}>{p.display}</option>
            ))}
          </select>
        ) : (
          <span className={`nle-director-state ${selected ? 'ok' : 'warn'}`}>
            <span className={`dot ${selected ? 'dot-ok' : ''}`} />
            {selected ? 'Online' : 'Offline'}
          </span>
        )}
      </div>

      {providers !== null && usable.length === 0 && (
        <p className="nle-chat-offline">
          No enabled provider with a stored key. <Link to="/settings">Open Settings</Link> to connect one — the Director
          edits the timeline autonomously once online.
        </p>
      )}

      <div className="nle-chat-box" ref={boxRef} aria-live="polite">
        {messages.length === 0 && (
          <div className="nle-chat-bubble assistant">
            <p>
              I can edit this timeline for you — trim, arrange, add titles, effects, transitions and music. Changes are
              applied automatically and can be undone. Final export still needs your approval.
            </p>
          </div>
        )}
        {messages.map((m) => {
          const action = m.actions[0]
          const isEdit = action?.type === 'edit_timeline'
          const appliedOps = action?.operations ?? []
          return (
            <div key={m.id} className={`nle-chat-msg ${m.role} ${m.failed ? 'failed' : ''}`}>
              {m.role === 'assistant' && <RobotBadge small />}
              <div className={`nle-chat-bubble ${m.role}`}>
                <div className="nle-chat-text">{m.content}</div>
                {m.failed && <div className="nle-error-text">Not delivered — see the error below.</div>}
                {isEdit && appliedOps.length > 0 && (
                  <ul className="nle-op-list">
                    {appliedOps.slice(0, 8).map((op, i) => (
                      <li key={i}>
                        <span className="nle-op-check" aria-hidden="true">✓</span>
                        <span>{op}</span>
                      </li>
                    ))}
                    {appliedOps.length > 8 && <li className="nle-muted">+{appliedOps.length - 8} more changes</li>}
                  </ul>
                )}
                {m.warnings.length > 0 && (
                  <ul className="nle-warn-list">
                    {m.warnings.map((w, i) => (
                      <li key={i}>{w}</li>
                    ))}
                  </ul>
                )}
                {action && !isEdit && (
                  <div className="nle-chat-action-row">
                    {m.status === 'proposed' ? (
                      <>
                        <span className="nle-proposed-label">Proposed: {describeAction(action)}</span>
                        <div className="nle-form-actions">
                          <button type="button" className="nle-ghost-btn" onClick={() => dismiss(m)}>Dismiss</button>
                          <button type="button" className="nle-small-btn active" onClick={() => execute(m)}>Run this</button>
                        </div>
                      </>
                    ) : (
                      <span className={`nle-action-badge ${m.status}`}>
                        {m.status}: {describeAction(action)}
                      </span>
                    )}
                  </div>
                )}
                {isEdit && action?.applied && (
                  <div className="nle-op-footer">
                    <span className="nle-op-meta">
                      Revision {action.revision}{action.aspect ? ` · ${action.aspect}` : ''} · applied
                    </span>
                    {action.revision === cursor && cursor > 1 && (
                      <button type="button" className="nle-undo-link" onClick={onUndo} title="Undo this AI edit">
                        Undo
                      </button>
                    )}
                  </div>
                )}
                {m.question && <div className="nle-chat-question">Question: {m.question}</div>}
                <span className="nle-chat-time">{fmtClockTime(m.created_at)}</span>
              </div>
            </div>
          )
        })}
        {sending && (
          <div className="nle-chat-msg assistant">
            <RobotBadge small />
            <div className="nle-chat-bubble assistant thinking">
              <span className="nle-typing-dots"><i /><i /><i /></span>
              <span className="nle-muted nle-tiny">AI Director is editing…</span>
            </div>
          </div>
        )}
      </div>

      {error && <p className="nle-error-text nle-chat-error">{error}</p>}

      <div className="nle-suggestions">
        <div className="nle-suggestions-title">✦ Suggested Commands</div>
        {suggestions.map((s, i) => (
          <button key={s} type="button" className="nle-suggestion" onClick={() => pickSuggestion(s)}>
            <span className="nle-suggestion-icon" aria-hidden="true">{SUGGESTION_ICONS[i % SUGGESTION_ICONS.length]}</span>
            <span>{s}</span>
          </button>
        ))}
      </div>

      <form className="nle-composer" onSubmit={submit}>
        <input
          ref={inputRef}
          placeholder="Describe your edit or ask anything..."
          value={input}
          onChange={(e) => setInput(e.target.value)}
          aria-label="Message the AI Director"
        />
        <button
          type="submit"
          className="nle-send-btn"
          disabled={sending || !input.trim()}
          aria-label="Send message"
          title={usable.length === 0 ? 'Connect an AI provider in Settings first' : 'Send'}
        >
          <svg viewBox="0 0 20 20" width="17" height="17" fill="currentColor" aria-hidden="true"><path d="M17.5 2.5 2.8 9.2l5.4 1.6 1.7 5.4 7.6-13.7Zm-3 3L8.6 10" /></svg>
        </button>
      </form>
    </aside>
  )
}
