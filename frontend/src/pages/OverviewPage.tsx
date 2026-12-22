import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../api'
import VideoThumb from '../components/VideoThumb'
import { deriveProductionState, fmtDate, latestApproval, latestFinal, loadProjectBundles } from '../lib/aggregate'
import type { ProjectBundle } from '../lib/aggregate'

interface HealthLite {
  status: string
  active_jobs: number
  n8n_webhook_configured: boolean
}

export default function OverviewPage() {
  const [bundles, setBundles] = useState<ProjectBundle[] | null>(null)
  const [health, setHealth] = useState<HealthLite | null>(null)
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    try {
      const [b, h] = await Promise.all([loadProjectBundles(), api.health() as Promise<unknown>])
      setBundles(b)
      setHealth(h as HealthLite)
      setError('')
    } catch (e: any) {
      setError(e.message)
    }
  }, [])

  useEffect(() => {
    load()
    const t = setInterval(load, 10000)
    return () => clearInterval(t)
  }, [load])

  if (error) return <p className="error">{error}</p>
  if (!bundles || !health) return <p className="muted">Loading…</p>

  const finalStates = bundles
    .map((b) => ({ b, final: latestFinal(b.artifacts) }))
    .filter((x) => x.final)
  const forReview = finalStates.filter((x) => {
    const ap = latestApproval(x.b.approvals, x.final!.id)
    return !ap
  }).length
  const approved = finalStates.filter((x) => {
    const ap = latestApproval(x.b.approvals, x.final!.id)
    return ap?.decision === 'approved'
  }).length

  const stats = [
    { label: 'Projects', value: bundles.length, sub: 'total productions' },
    { label: 'In Progress', value: health.active_jobs, sub: health.active_jobs ? 'rendering now' : 'idle' },
    { label: 'For Review', value: forReview, sub: forReview ? 'awaiting approval' : 'nothing pending' },
    { label: 'Approved', value: approved, sub: 'ready to export' },
  ]

  const recent = [...bundles]
    .sort((a, b) => b.project.updated_at.localeCompare(a.project.updated_at))
    .slice(0, 6)

  return (
    <div className="overview">
      <div className="page-head">
        <div>
          <h1>Production Overview</h1>
          <p className="page-sub muted">Your creative pipeline at a glance.</p>
        </div>
        <Link to="/?new=1" className="btn-primary">
          + New Project
        </Link>
      </div>

      <div className="home-status" aria-label="System status">
        <span className={`dot ${health.status === 'ok' ? 'dot-ok' : 'dot-bad'}`} />
        <span>{health.status === 'ok' ? 'System healthy' : 'System degraded'}</span>
        <span className="muted">·</span>
        <span className="muted">{health.active_jobs} active jobs</span>
        <span className="muted">·</span>
        <span className="muted">publishing {health.n8n_webhook_configured ? 'on' : 'off'}</span>
      </div>

      <div className="stat-grid">
        {stats.map((s) => (
          <div key={s.label} className="stat-card">
            <div className="stat-value">{s.value}</div>
            <div className="stat-label">{s.label}</div>
            <div className="stat-sub muted">{s.sub}</div>
          </div>
        ))}
      </div>

      <div className="panel-head home-recent-head">
        <span className="panel-title">Recent projects</span>
        <Link to="/" className="muted small">
          View all →
        </Link>
      </div>

      {recent.length === 0 ? (
        <div className="empty-state">
          <p>No projects yet.</p>
          <p className="muted">
            Create your first production to start importing footage — <Link to="/?new=1">New Project</Link>.
          </p>
        </div>
      ) : (
        <div className="grid project-grid">
          {recent.map((b) => {
            const state = deriveProductionState(b)
            const final = latestFinal(b.artifacts)
            return (
              <Link key={b.project.id} to={`/projects/${b.project.id}`} className="project-card2">
                <div className="pc-media">
                  {final ? (
                    <VideoThumb className="pc-thumb" src={`/api/artifacts/${final.id}/preview`} />
                  ) : (
                    <div className="pc-collage" aria-hidden="true">
                      {b.media.slice(0, 3).map((m) => (
                        <span key={m.id} className="pc-collage-tile">
                          <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5">
                            <rect x="3" y="5" width="18" height="14" rx="2" />
                            <path d="M3 9h18M8 5l-2 4M13 5l-2 4M18 5l-2 4" />
                          </svg>
                          <b>{m.filename}</b>
                        </span>
                      ))}
                      {b.media.length === 0 && <span className="pc-media-empty">No footage yet</span>}
                    </div>
                  )}
                </div>
                <div className="pc-body">
                  <div className="pc-title-row">
                    <span className="project-card-name">{b.project.name}</span>
                    <span className={`pc-dot tone-${state.tone}`} title={state.label} />
                  </div>
                  <div className="project-card-meta muted">
                    {state.label} / {b.media.length} clip{b.media.length === 1 ? '' : 's'}
                  </div>
                  <div className="project-card-foot muted small">
                    <span>Updated {fmtDate(b.project.updated_at)}</span>
                  </div>
                </div>
              </Link>
            )
          })}
        </div>
      )}
    </div>
  )
}
