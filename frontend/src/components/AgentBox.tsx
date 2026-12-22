import { useEffect, useState } from 'react'
import { api } from '../api'
import type { Approval, Artifact, Job, Provider } from '../api'
import ChatPanel from '../pages/ChatPanel'

const PLANNED_ROLES = [
  { name: 'Vision', note: 'Scene and frame analysis — planned, not implemented' },
  { name: 'Story', note: 'Narrative and shot selection — planned, not implemented' },
  { name: 'Audio', note: 'Speech, music, natural sound — planned, not implemented' },
  { name: 'Color', note: 'Visual treatment / look consistency — planned, not implemented' },
  { name: 'Editor', note: 'Timeline and render operations — planned, not implemented' },
  { name: 'QC', note: 'Output validation and defects — planned, not implemented' },
]

const JOB_LABELS: Record<string, string> = {
  fast_reel: 'Fast reel render',
  qc_check: 'Quality check',
}

const STAGE_LABELS: Record<string, string> = {
  probe: 'probe',
  fast_run: 'cut · grade · mix',
  validate: 'validate',
  qc_measure: 'measure',
  validate_qc: 'validate QC',
}

const STORAGE_KEY = 'studio.agent.provider'

interface Props {
  projectId: string
  activeJob: Job | null
  latestJob: Job | null
  latestFinal: Artifact | null
  latestApproval: Approval | undefined
  onJobCreated: () => void
  onShowLog: (jobId: string) => void
}

function RobotIcon() {
  return (
    <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
      <rect x="3.5" y="6" width="13" height="9" rx="2.5" />
      <circle cx="7.5" cy="10.2" r="1.1" fill="currentColor" stroke="none" />
      <circle cx="12.5" cy="10.2" r="1.1" fill="currentColor" stroke="none" />
      <path d="M10 3v3M7 17.4h6" strokeLinecap="round" />
    </svg>
  )
}

function RoleIcon({ name }: { name: string }) {
  const p = {
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.5,
    width: 16,
    height: 16,
    viewBox: '0 0 20 20',
    'aria-hidden': true as const,
  }
  switch (name) {
    case 'Vision':
      return (
        <svg {...p}>
          <path d="M1.8 10S5 4.8 10 4.8 18.2 10 18.2 10 15 15.2 10 15.2 1.8 10 1.8 10Z" />
          <circle cx="10" cy="10" r="2.4" />
        </svg>
      )
    case 'Story':
      return (
        <svg {...p}>
          <path d="M4 3.5h8.5A2.5 2.5 0 0 1 15 6v10.5H6.5A2.5 2.5 0 0 1 4 14V3.5Z" />
          <path d="M4 14a2.5 2.5 0 0 1 2.5-2.5H15" />
        </svg>
      )
    case 'Audio':
      return (
        <svg {...p}>
          <path d="M8 14.5V5l7-1.5v9" />
          <circle cx="6" cy="14.5" r="2" />
          <circle cx="13" cy="12.5" r="2" />
        </svg>
      )
    case 'Color':
      return (
        <svg {...p}>
          <path d="M10 2.8S4.2 9 4.2 12.6a5.8 5.8 0 0 0 11.6 0C15.8 9 10 2.8 10 2.8Z" />
        </svg>
      )
    case 'Editor':
      return (
        <svg {...p}>
          <rect x="2.5" y="4.5" width="15" height="11" rx="2" />
          <path d="M2.5 8h15M7 4.5L5.5 8M12 4.5L10.5 8" />
        </svg>
      )
    case 'QC':
      return (
        <svg {...p}>
          <circle cx="10" cy="10" r="7.2" />
          <path d="M6.8 10.2l2.1 2.2 4.3-4.4" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      )
    default:
      return null
  }
}

export default function AgentBox({
  projectId,
  activeJob,
  latestJob,
  latestFinal,
  latestApproval,
  onJobCreated,
  onShowLog,
}: Props) {
  const [providers, setProviders] = useState<Provider[] | null>(null)
  const [selectedId, setSelectedId] = useState<string>(() => {
    try {
      return window.localStorage.getItem(STORAGE_KEY) ?? ''
    } catch {
      return ''
    }
  })

  useEffect(() => {
    let stopped = false
    const load = async () => {
      try {
        const b = await api.listProviders()
        if (!stopped) setProviders(b.providers)
      } catch {
        if (!stopped) setProviders([])
      }
    }
    load()
    const t = setInterval(load, 15000)
    return () => {
      stopped = true
      clearInterval(t)
    }
  }, [projectId])

  const usable = (providers ?? []).filter((p) => p.enabled && p.api_key_set)
  const selected = usable.find((p) => p.id === selectedId) ?? usable[0] ?? null

  useEffect(() => {
    if (providers === null || usable.length === 0) return
    if (!usable.some((p) => p.id === selectedId)) {
      setSelectedId(usable[0].id)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [providers, selectedId])

  function pickProvider(id: string) {
    setSelectedId(id)
    try {
      window.localStorage.setItem(STORAGE_KEY, id)
    } catch {
      /* storage unavailable */
    }
  }

  const taskJob = activeJob ?? latestJob ?? null

  let gate: { text: string; tone: 'ok' | 'warn' | 'bad' | 'muted' }
  if (!latestFinal) {
    gate = { text: 'No preview yet — render a production job first.', tone: 'muted' }
  } else if (latestApproval?.decision === 'approved') {
    gate = { text: 'Approved — publishing is unlocked for this artifact.', tone: 'ok' }
  } else if (latestApproval?.decision === 'rejected') {
    gate = { text: 'Changes requested — re-render or revise before approval.', tone: 'bad' }
  } else {
    gate = { text: 'Preview awaiting your approval — final export stays locked until you approve.', tone: 'warn' }
  }

  return (
    <aside className="agent-box" aria-label="Agent Box">
      <div className="agent-head">
        <span className="agent-avatar" aria-hidden="true">
          <RobotIcon />
        </span>
        <span className="agent-title">Agent Box</span>
        <span
          className="chip chip-purple agent-mode"
          title="An artifact requires explicit approval before it can be published"
        >
          Review mode
        </span>
      </div>

      <div className="agent-identity">
        <div className="agent-id-row">
          <span className="agent-name">AI Director</span>
          <span className={`agent-state ${selected ? 'ok' : 'warn'}`}>
            <span className={`dot ${selected ? 'dot-ok' : ''}`} />
            {selected ? 'Configured' : 'Not configured'}
          </span>
        </div>
        {usable.length > 0 && (
          <label className="agent-provider-pick">
            <span className="agent-label">Provider</span>
            <select
              aria-label="Provider for the Director chat"
              value={selected?.id ?? ''}
              onChange={(e) => pickProvider(e.target.value)}
            >
              {usable.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.display} · {p.model}
                </option>
              ))}
            </select>
          </label>
        )}
        <div className="agent-id-sub muted small">
          {providers === null
            ? 'Checking provider configuration…'
            : selected
              ? `${selected.display} · ${selected.model} — it proposes actions; you confirm each one.`
              : 'No enabled provider with a stored key. Add one in Settings to enable the Director chat.'}
        </div>
      </div>

      <div className="agent-block">
        <div className="agent-label">Planned specialists</div>
        <div className="agent-roles">
          {PLANNED_ROLES.map((r) => (
            <span key={r.name} className="agent-role" title={r.note}>
              <RoleIcon name={r.name} />
              <em>{r.name}</em>
            </span>
          ))}
        </div>
        <div className="muted small agent-hint">
          Specialist agents are not implemented yet — the Director chat below runs on your configured provider.
        </div>
      </div>

      <div className="agent-block">
        <div className="agent-label">Current task</div>
        {taskJob ? (
          <div className="agent-task">
            <div className="agent-task-row">
              <span className={activeJob ? 'agent-task-name' : 'agent-task-name muted'}>
                {JOB_LABELS[taskJob.job_type] ?? taskJob.job_type}
              </span>
              <span className={`badge badge-${taskJob.status}`}>{taskJob.status}</span>
            </div>
            <div className="agent-task-stages small">
              {taskJob.stages.length === 0 && <span className="muted">stages not started</span>}
              {taskJob.stages.map((s) => (
                <span key={s.name} className={`stage-inline stage-${s.status}`}>
                  {STAGE_LABELS[s.name] ?? s.name}
                </span>
              ))}
            </div>
            {taskJob.error && <div className="stage-error">{taskJob.error.slice(0, 200)}</div>}
            <button className="secondary btn-xs" onClick={() => onShowLog(taskJob.id)}>
              View log
            </button>
          </div>
        ) : (
          <div className="muted small">No jobs yet. Run a production job to create real task activity.</div>
        )}
      </div>

      <div className="agent-block">
        <div className="agent-label">Review gate</div>
        <div className={`agent-gate gate-${gate.tone}`}>{gate.text}</div>
      </div>

      <div className="agent-chat">
        <ChatPanel projectId={projectId} onJobCreated={onJobCreated} providerId={selected?.id ?? null} />
      </div>
    </aside>
  )
}
