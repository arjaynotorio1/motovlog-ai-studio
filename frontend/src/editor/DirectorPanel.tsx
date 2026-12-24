import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../api'
import type { ChatAction, ChatMessage, Job, Provider } from '../api'

const STORAGE_KEY = 'studio.agent.provider'

const SUGGESTION_ICONS = ['✂', '▤', '✓', '◎', '♫', '✦']

const PLAN_ACTION_TYPES = new Set([
  'edit_timeline', 'undo_timeline', 'redo_timeline', 'copy_aspect', 'delete_media', 'refresh_analysis',
])
const JOB_ACTION_TYPES = new Set(['render_timeline', 'create_fast_job', 'qc_check', 'retry_job', 'refresh_analysis'])

const JOB_TYPE_BY_ACTION: Record<string, string> = {
  render_timeline: 'timeline',
  create_fast_job: 'fast_reel',
  qc_check: 'qc_check',
  refresh_analysis: 'analysis',
}

const JOB_STAGE_LABELS: Record<string, string> = {
  prepare: 'Preparing timeline',
  render: 'Rendering tracks',
  validate: 'Validating output',
  probe: 'Probing footage',
  fast_run: 'Building reel',
  qc_measure: 'Measuring quality',
  validate_qc: 'Writing QC report',
  analysis: 'Analyzing footage and vision',
}

const ACTIVE_JOB_STATUSES = new Set(['queued', 'running'])

type LocalMessage = ChatMessage & { failed?: boolean }

function jobLabel(jobType?: string): string {
  switch (jobType) {
    case 'timeline':
      return 'Rendering timeline'
    case 'fast_reel':
      return 'Cutting fast reel'
    case 'qc_check':
      return 'Running QC check'
    case 'analysis':
      return 'Analyzing footage'
    default:
      return 'Running job'
  }
}

function actionJobId(a: ChatAction): string | null {
  if (!JOB_ACTION_TYPES.has(a.type) || !a.applied || a.failed) return null
  const r = (a.result || {}) as Record<string, unknown>
  return typeof r.job_id === 'string' && r.job_id ? r.job_id : null
}

function actionJobType(a: ChatAction, r: Record<string, unknown>): string {
  return typeof r.job_type === 'string' && r.job_type
    ? r.job_type
    : (JOB_TYPE_BY_ACTION[a.type] || '')
}

function fmtClockTime(iso: string): string {
  try {
    return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  } catch {
    return ''
  }
}

function shortId(id: unknown): string {
  return typeof id === 'string' ? `${id.slice(0, 8)}…` : ''
}

function describeAction(a: ChatAction): string {
  switch (a.type) {
    case 'create_fast_job': {
      const o = (a.options || {}) as Record<string, unknown>
      const bits = [`${o.duration_s}s`, `pace ${o.pace}`, `music: ${o.music_mode}`]
      if (o.music_file) bits.push(String(o.music_file))
      return `Cut a fast reel (${bits.join(', ')})`
    }
    case 'qc_check':
      return 'Run QC on the latest final'
    case 'render_timeline': {
      const parts: string[] = []
      if (a.aspect) parts.push(`${a.aspect}`)
      if (a.platform) parts.push(String(a.platform))
      return `Render timeline${parts.length ? ` (${parts.join(', ')})` : ''}`
    }
    case 'undo_timeline':
      return 'Undo timeline edit'
    case 'redo_timeline':
      return 'Redo timeline edit'
    case 'copy_aspect':
      return `Copy ${a.from} timeline to ${a.to}`
    case 'set_active_aspect':
      return `Switch active edit variant to ${a.aspect}`
    case 'cancel_job':
      return `Cancel job ${shortId(a.job_id)}`
    case 'retry_job':
      return `Retry job ${shortId(a.job_id)}`
    case 'refresh_analysis':
      return 'Refresh footage analysis'
    case 'generate_caption':
      return 'Generate caption'
    case 'approve_artifact':
      return `Approve ${a.artifact_id ? `artifact ${shortId(a.artifact_id)}` : 'latest final render'}`
    case 'reject_artifact':
      return `Reject ${a.artifact_id ? `artifact ${shortId(a.artifact_id)}` : 'latest final render'}`
    case 'publish': {
      const platforms = Array.isArray(a.platforms) ? (a.platforms as string[]).join(', ') : 'project platform'
      return `Publish (dry run) to ${platforms} - nothing is uploaded`
    }
    case 'retry_publish':
      return `Retry publish job ${shortId(a.publish_job_id)}`
    case 'cancel_publish':
      return `Cancel publish job ${shortId(a.publish_job_id)}`
    case 'delete_media':
      return `Delete media clip ${shortId(a.asset_id)} and remove its timeline clips`
    case 'delete_project':
      return a.delete_files ? 'Delete project AND its folder on disk' : 'Delete project (files kept)'
    default:
      return a.type
  }
}

function actionDetail(a: ChatAction): string {
  const r = (a.result || {}) as Record<string, unknown>
  if (a.failed) return typeof r.error === 'string' ? r.error : (a.summary || '')
  if (typeof r.job_id === 'string') {
    const st = typeof r.status === 'string' ? r.status : ''
    return `job ${shortId(r.job_id)}${st ? ` · ${st}` : ''}`
  }
  if (typeof r.publish_job_id === 'string') {
    return `publish job ${shortId(r.publish_job_id)} · ${String(r.status || r.mode || '')}`
  }
  if (a.type === 'undo_timeline' || a.type === 'redo_timeline' || a.type === 'copy_aspect') {
    return r.revision != null ? `revision ${r.revision}` : ''
  }
  if (a.type === 'approve_artifact' || a.type === 'reject_artifact') {
    return r.decision ? String(r.decision) : ''
  }
  if (a.type === 'delete_media') {
    return typeof r.filename === 'string' ? `deleted ${r.filename}` : ''
  }
  if (a.type === 'delete_project') {
    return r.files_deleted ? 'folder removed' : 'files kept'
  }
  return a.summary || ''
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

function CaptionBox({ result }: { result: Record<string, unknown> }) {
  const title = typeof result.title === 'string' ? result.title : ''
  const description = typeof result.description === 'string' ? result.description : ''
  const hashtags = Array.isArray(result.hashtags) ? (result.hashtags as string[]) : []
  if (!title && !description) return null
  return (
    <div className="nle-caption-box">
      {title && <strong>{title}</strong>}
      {description && <span>{description}</span>}
      {hashtags.length > 0 && <em>{hashtags.join(' ')}</em>}
    </div>
  )
}

function JobProgress({
  jobId,
  jobType,
  job,
  fallbackStatus,
}: {
  jobId: string
  jobType: string
  job?: Job
  fallbackStatus: string
}) {
  const status = job?.status ?? fallbackStatus
  const active = ACTIVE_JOB_STATUSES.has(status)
  const label = jobLabel(jobType)
  const stages = job?.stages || []
  const currentStage = stages.find((s) => ACTIVE_JOB_STATUSES.has(s.status)) || stages[stages.length - 1]
  const headline = active
    ? `${label}…`
    : status === 'succeeded'
      ? `${label} finished`
      : status === 'cancelled'
        ? `${label} cancelled`
        : `${label} failed`
  const icon = active ? (
    <span className="nle-spinner" aria-hidden="true" />
  ) : (
    <span className={`nle-job-ico ${status === 'succeeded' ? '' : 'bad'}`} aria-hidden="true">
      {status === 'succeeded' ? '✓' : '!'}
    </span>
  )
  return (
    <div className={`nle-job-live ${status}`}>
      <div className="nle-job-live-head">
        {icon}
        <span className="nle-job-live-title">{headline}</span>
        <span className="nle-job-live-status">{status}</span>
      </div>
      {active && (
        <>
          <div className="nle-job-live-meta">
            <span>
              {currentStage
                ? `${JOB_STAGE_LABELS[currentStage.name] ?? currentStage.name}`
                : 'Waiting for a worker'}
            </span>
            <span>job {shortId(jobId)}</span>
          </div>
          <div className="nle-job-live-bar" aria-hidden="true"><i /></div>
          {stages.length > 0 && (
            <div className="nle-job-stages">
              {stages.map((s) => (
                <span key={s.name} className={`nle-job-stage ${s.status}`}>
                  {JOB_STAGE_LABELS[s.name] ?? s.name}
                </span>
              ))}
            </div>
          )}
        </>
      )}
      {status === 'failed' && (
        <div className="nle-job-live-meta">
          <span className="nle-error-text">{job?.error?.slice(0, 180) || `job ${shortId(jobId)} failed — see the job log`}</span>
        </div>
      )}
    </div>
  )
}

export default function DirectorPanel({
  projectId,
  cursor,
  targetDuration,
  onPlanChanged,
  onUndo,
  onJobCreated,
  onProjectDeleted,
  collapsed = false,
  onToggleCollapse,
  initialMessage = '',
}: {
  projectId: string
  cursor: number
  targetDuration: number
  onPlanChanged: () => void
  onUndo: () => void
  onJobCreated: () => void
  onProjectDeleted: () => void
  collapsed?: boolean
  onToggleCollapse?: () => void
  initialMessage?: string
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
  const [olderCursor, setOlderCursor] = useState<string | null>(null)
  const [hasMore, setHasMore] = useState(false)
  const [loadingOlder, setLoadingOlder] = useState(false)
  const [executingId, setExecutingId] = useState<string | null>(null)
  const [input, setInput] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const [jobState, setJobState] = useState<Record<string, Job>>({})
  const jobStateRef = useRef<Record<string, Job>>({})
  const boxRef = useRef<HTMLDivElement | null>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)

  useEffect(() => {
    if (initialMessage) setInput((prev) => prev || initialMessage)
  }, [initialMessage])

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

  const reloadMessages = useCallback(async () => {
    try {
      const b = await api.chatHistory(projectId)
      setMessages(b.messages)
      setOlderCursor(b.older_cursor)
      setHasMore(Boolean(b.has_more))
    } catch {
      /* project may have been deleted */
    }
  }, [projectId])

  const loadOlderMessages = useCallback(async () => {
    if (!olderCursor || loadingOlder) return
    setLoadingOlder(true)
    setError('')
    try {
      const b = await api.chatHistory(projectId, { before: olderCursor })
      setMessages((prev) => {
        const seen = new Set(prev.map((m) => m.id))
        return [...b.messages.filter((m) => !seen.has(m.id)), ...prev]
      })
      setOlderCursor(b.older_cursor)
      setHasMore(Boolean(b.has_more))
    } catch (e: any) {
      setError(e.message || 'Could not load older messages')
    } finally {
      setLoadingOlder(false)
    }
  }, [projectId, olderCursor, loadingOlder])

  useEffect(() => {
    let alive = true
    api
      .chatHistory(projectId)
      .then((b) => {
        if (!alive) return
        setMessages(b.messages)
        setOlderCursor(b.older_cursor)
        setHasMore(Boolean(b.has_more))
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [projectId])

  // Jobs launched from chat actions (renders, fast reels, QC, retries) stay
  // visible inside the message and are polled until they finish.
  const trackedJobs = useMemo(() => {
    const out: { id: string; jobType: string; initialStatus: string }[] = []
    const seen = new Set<string>()
    for (const m of messages) {
      for (const a of m.actions || []) {
        const id = actionJobId(a)
        if (!id || seen.has(id)) continue
        seen.add(id)
        const r = (a.result || {}) as Record<string, unknown>
        out.push({
          id,
          jobType: actionJobType(a, r),
          initialStatus: typeof r.status === 'string' ? r.status : 'queued',
        })
      }
    }
    return out
  }, [messages])

  const trackedJobsKey = trackedJobs.map((j) => `${j.id}:${j.initialStatus}`).join(',')

  useEffect(() => {
    jobStateRef.current = jobState
  }, [jobState])

  useEffect(() => {
    if (!trackedJobsKey) return
    let alive = true
    const ids = trackedJobsKey.split(',').map((s) => s.split(':')[0]).filter(Boolean)
    const tick = async () => {
      for (const id of ids) {
        const current = jobStateRef.current[id]
        if (current && !ACTIVE_JOB_STATUSES.has(current.status)) continue
        try {
          const job = await api.getJob(id)
          if (!alive) return
          setJobState((prev) => {
            const old = prev[id]
            if (
              old &&
              old.status === job.status &&
              old.stages.length === job.stages.length &&
              old.finished_at === job.finished_at &&
              old.error === job.error
            ) {
              return prev
            }
            return { ...prev, [id]: job }
          })
        } catch {
          /* job may belong to a deleted project */
        }
      }
    }
    void tick()
    const t = window.setInterval(() => void tick(), 1500)
    return () => {
      alive = false
      window.clearInterval(t)
    }
  }, [trackedJobsKey])

  const trackedById = useMemo(() => {
    const map = new Map<string, { jobType: string; initialStatus: string }>()
    for (const t of trackedJobs) map.set(t.id, t)
    return map
  }, [trackedJobs])

  const activeJobs = trackedJobs.filter((t) =>
    ACTIVE_JOB_STATUSES.has(jobState[t.id]?.status ?? t.initialStatus),
  )

  useEffect(() => {
    requestAnimationFrame(() => {
      if (boxRef.current) boxRef.current.scrollTop = boxRef.current.scrollHeight
    })
  }, [messages, sending, activeJobs.length])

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

  function notifyForActions(actions: ChatAction[]) {
    const planChanged = actions.some((a) => a.applied && PLAN_ACTION_TYPES.has(a.type))
    const jobStarted = actions.some((a) => {
      if (!a.applied) return false
      const r = (a.result || {}) as Record<string, unknown>
      return typeof r.job_id === 'string' || JOB_ACTION_TYPES.has(a.type)
    })
    if (planChanged) onPlanChanged()
    if (jobStarted) onJobCreated()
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
      notifyForActions(reply.actions || [])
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
    if (executingId) return
    setError('')
    setExecutingId(m.id)
    try {
      const res = await api.executeChatActions(m.id)
      if (res.project_deleted) {
        onProjectDeleted()
        return
      }
      await reloadMessages()
      const planChanged = (res.results || []).some(
        (r) => r.ok && (PLAN_ACTION_TYPES.has(r.type) || r.type === 'edit_timeline'),
      )
      const jobStarted = (res.jobs || []).length > 0 || (res.results || []).some((r) => r.type === 'retry_publish')
      if (planChanged) onPlanChanged()
      if (jobStarted) onJobCreated()
      if (res.status === 'partial' || res.status === 'failed') {
        setError(res.execution?.error || 'Some proposed actions did not complete; review the recovery details below.')
      }
    } catch (e: any) {
      setError(e.message || 'Action failed')
      await reloadMessages()
    } finally {
      setExecutingId(null)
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
    "What's the render status? Show the job log",
    'Run QC and explain the scores',
    'Inspect the final render for repeated scenes',
    'Generate a caption and prepare a dry-run publish',
    'Add a title intro',
  ]

  if (collapsed) {
    return (
      <aside className="nle-right collapsed" aria-label="AI Director chat (collapsed)">
        <button type="button" className="nle-director-collapsed-btn" onClick={onToggleCollapse} title="Expand AI Director" aria-label="Expand AI Director">
          <RobotBadge small />
          <span>AI</span>
        </button>
      </aside>
    )
  }

  return (
    <aside className="nle-right" aria-label="AI Director chat">
      <div className="nle-chat-head">
        <RobotBadge />
        <span className="nle-chat-title">AI AGENT CHAT</span>
        <span className={`nle-status ${selected ? 'ok' : 'warn'}`}>
          <span className={`dot ${selected ? 'dot-ok' : ''}`} />
          {selected ? 'Online' : 'Offline'}
        </span>
        {onToggleCollapse && (
          <button type="button" className="nle-icon-btn nle-chat-collapse" onClick={onToggleCollapse} title="Collapse AI Director" aria-label="Collapse AI Director">›</button>
        )}
      </div>

      <div className="nle-director-card">
        <RobotBadge />
        <div className="nle-director-main">
          <span className="nle-director-name">AI Director{selected?.model ? ` ? ${selected.model}` : ''}</span>
          <span className="nle-muted nle-tiny">{selected?.display ? `${selected.display} | ` : ''}Reads logs, QC and renders; edits the timeline</span>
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
          can then read logs/QC, edit the timeline and run jobs.
        </p>
      )}

      <div className="nle-chat-box" ref={boxRef} aria-live="polite">
        {messages.length === 0 && (
          <div className="nle-chat-bubble assistant">
            <p>
              Ask me anything about this project or tell me what to do: trim/edit the timeline, render, run QC,
              check job logs, inspect the final render, approve, or prepare a dry-run publish.
            </p>
          </div>
        )}
        {hasMore && (
          <div className="nle-chat-more">
            <button
              type="button"
              className="nle-small-btn"
              disabled={loadingOlder}
              onClick={() => void loadOlderMessages()}
            >
              {loadingOlder ? 'Loading older...' : 'Load older messages'}
            </button>
          </div>
        )}
        {messages.map((m) => {
          const actions = m.actions || []
          const trails = m.tool_trail || []
          return (
            <div key={m.id} className={`nle-chat-msg ${m.role} ${m.failed ? 'failed' : ''}`}>
              {m.role === 'assistant' && <RobotBadge small />}
              <div className={`nle-chat-bubble ${m.role}`}>
                {trails.length > 0 && (
                  <ul className="nle-tool-trail">
                    {trails.map((t, i) => (
                      <li key={i}>
                        <span className={`nle-trail-dot ${t.ok ? '' : 'bad'}`} aria-hidden="true" />
                        <span>{t.summary || t.type}</span>
                      </li>
                    ))}
                  </ul>
                )}
                <div className="nle-chat-text">{m.content}</div>
                {m.failed && <div className="nle-error-text">Not delivered — see the error below.</div>}
                {actions.length > 0 && (
                  <div className="nle-action-list">
                    {actions.map((action, idx) => {
                      if (action.type === 'edit_timeline' && action.applied) {
                        const ops = action.operations ?? []
                        return (
                          <div key={idx}>
                            {ops.length > 0 && (
                              <ul className="nle-op-list">
                                {ops.slice(0, 8).map((op, i) => (
                                  <li key={i}>
                                    <span className="nle-op-check" aria-hidden="true">✓</span>
                                    <span>{op}</span>
                                  </li>
                                ))}
                                {ops.length > 8 && <li className="nle-muted">+{ops.length - 8} more changes</li>}
                              </ul>
                            )}
                            <div className="nle-op-footer">
                              <span className="nle-op-meta">
                                Revision {action.revision}{action.aspect ? ` · ${action.aspect}` : ''} · applied
                              </span>
                              {action.revision === cursor && cursor > 1 && m.status !== 'proposed' && (
                                <button type="button" className="nle-undo-link" onClick={onUndo} title="Undo this AI edit">
                                  Undo
                                </button>
                              )}
                            </div>
                          </div>
                        )
                      }
                      const isProposed =
                        !action.applied && !action.failed && m.status === 'proposed' && idx === actions.length - 1
                      if (isProposed) {
                        return (
                          <div key={idx} className="nle-proposed-block">
                            <span className="nle-proposed-title">Confirm: {describeAction(action)}</span>
                            {action.type === 'publish' && (
                              <span className="nle-muted nle-tiny">Publishing is disabled — this only creates a dry-run publish job.</span>
                            )}
                            <div className="nle-form-actions">
                              <button type="button" className="nle-ghost-btn" onClick={() => dismiss(m)}>Dismiss</button>
                              <button type="button" className="nle-small-btn active" disabled={executingId === m.id} onClick={() => execute(m)}>
                                {executingId === m.id ? 'Running...' : 'Run this'}
                              </button>
                            </div>
                          </div>
                        )
                      }
                      const jobId = actionJobId(action)
                      const tracked = jobId ? trackedById.get(jobId) : undefined
                      const liveJob = jobId ? jobState[jobId] : undefined
                      const liveStatus = jobId ? (liveJob?.status ?? tracked?.initialStatus ?? '') : ''
                      const jobType =
                        tracked?.jobType ??
                        (action.result && typeof (action.result as Record<string, unknown>).job_type === 'string'
                          ? String((action.result as Record<string, unknown>).job_type)
                          : '')
                      const pendingRecovery = !action.applied && !action.failed && !action.rolled_back && (m.status === 'partial' || m.status === 'failed')
                      const badge = action.rolled_back
                        ? 'rolled_back'
                        : action.failed || liveStatus === 'failed'
                          ? 'failed'
                          : liveStatus && ACTIVE_JOB_STATUSES.has(liveStatus)
                            ? 'working'
                            : liveStatus === 'cancelled'
                              ? 'cancelled'
                              : action.applied
                                ? 'executed'
                                : pendingRecovery
                                  ? 'pending'
                                  : m.status === 'dismissed'
                                    ? 'dismissed'
                                    : m.status
                      const detail = jobId
                        ? `job ${shortId(jobId)}${liveStatus ? ` · ${liveStatus}` : ''}`
                        : actionDetail(action)
                      return (
                        <div key={idx}>
                          <div className="nle-action-row">
                            <span className={`nle-action-badge ${badge}`}>
                              {badge === 'working' && <span className="nle-spinner tiny" aria-hidden="true" />}
                              {badge}
                            </span>
                            <span className="nle-action-desc">{describeAction(action)}</span>
                            {detail && <span className="nle-action-detail">{detail}</span>}
                            {action.rolled_back && (
                              <span className="nle-action-detail">rolled back: {String(action.rollback_detail || action.rollback_status || 'completed')}</span>
                            )}
                            {action.failed && action.error && (
                              <span className="nle-action-detail nle-error-text">{String(action.error).slice(0, 180)}</span>
                            )}
                          </div>
                          {jobId && tracked && (
                            <JobProgress
                              jobId={jobId}
                              jobType={jobType}
                              job={liveJob}
                              fallbackStatus={tracked.initialStatus}
                            />
                          )}
                          {action.type === 'generate_caption' && action.result && (
                            <CaptionBox result={action.result as Record<string, unknown>} />
                          )}
                        </div>
                      )
                    })}
                  </div>
                )}
                {(m.status === 'partial' || m.status === 'failed') && actions.some((a) => !a.applied) && (
                  <div className="nle-recovery-block" role="status">
                    <span className="nle-proposed-title">
                      Recovery: {m.status}
                      {m.execution?.attempt ? ` (attempt ${m.execution.attempt})` : ''}
                      {m.execution?.rollback_status ? ` - rollback ${m.execution.rollback_status}` : ''}
                    </span>
                    {m.execution?.error && <span className="nle-muted nle-tiny">{String(m.execution.error).slice(0, 220)}</span>}
                    <span className="nle-muted nle-tiny">Retry runs only failed or pending actions; already completed actions are skipped.</span>
                    <div className="nle-form-actions">
                      <button type="button" className="nle-ghost-btn" disabled={executingId === m.id} onClick={() => dismiss(m)}>Dismiss</button>
                      <button type="button" className="nle-small-btn active" disabled={executingId === m.id} onClick={() => execute(m)}>
                        {executingId === m.id ? 'Retrying...' : 'Retry remaining'}
                      </button>
                    </div>
                  </div>
                )}
                {m.warnings.length > 0 && (
                  <ul className="nle-warn-list">
                    {m.warnings.map((w, i) => (
                      <li key={i}>{w}</li>
                    ))}
                  </ul>
                )}
                {m.question && <div className="nle-chat-question">Question: {m.question}</div>}
                <span className="nle-chat-time">{fmtClockTime(m.created_at)}</span>
              </div>
            </div>
          )
        })}
        {(sending || activeJobs.length > 0 || executingId) && (
          <div className="nle-chat-msg assistant nle-working-msg" role="status" aria-live="polite">
            <RobotBadge small />
            <div className="nle-chat-bubble assistant thinking nle-working-bubble">
              <span className="nle-spinner" aria-hidden="true" />
              <div className="nle-working-text">
                {sending && (
                  <strong className="nle-working-title nle-thinking-line">
                    <span>AI Director is thinking</span>
                    <span className="nle-typing-dots" aria-hidden="true"><i /><i /><i /></span>
                  </strong>
                )}
                {executingId && (
                  <strong className="nle-working-title"><span className="nle-spinner" aria-hidden="true" /> Executing proposed actions...</strong>
                )}
                {activeJobs.map((t) => {
                  const job = jobState[t.id]
                  const stage = job?.stages.find((s) => ACTIVE_JOB_STATUSES.has(s.status))
                  const statusText = job?.status ?? t.initialStatus
                  return (
                    <span className="nle-working-line" key={t.id}>
                      <strong>{jobLabel(t.jobType)}…</strong>
                      <em>
                        {stage ? `${JOB_STAGE_LABELS[stage.name] ?? stage.name} · ` : ''}
                        job {shortId(t.id)} · {statusText}
                      </em>
                      <span className="nle-job-live-bar" aria-hidden="true"><i /></span>
                    </span>
                  )
                })}
              </div>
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
