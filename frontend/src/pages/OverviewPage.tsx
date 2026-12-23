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
  providers?: { id: string; display: string; enabled: boolean; api_key_set: boolean }[]
}

export default function OverviewPage() {
  const [bundles, setBundles] = useState<ProjectBundle[] | null>(null)
  const [health, setHealth] = useState<HealthLite | null>(null)
  const [providerLabel, setProviderLabel] = useState<string>('checking?')
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    try {
      const [b, h, pr] = await Promise.all([
        loadProjectBundles(),
        api.health() as Promise<unknown>,
        api.listProviders().catch(() => ({ providers: [] as any[] })),
      ])
      setBundles(b)
      setHealth(h as HealthLite)
      const active = (pr.providers || []).find((p: any) => p.enabled && p.api_key_set)
      setProviderLabel(active ? `${active.display} ? ${active.model}` : 'no provider')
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

  if (error) return <p className="error" role="alert">{error}</p>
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

  const inProgress = bundles.filter((b) => deriveProductionState(b).label === 'In Progress').length
  const stats = [
    { label: 'Projects', value: bundles.length, sub: 'total productions', to: '/' },
    { label: 'In Progress', value: Math.max(inProgress, health.active_jobs), sub: health.active_jobs ? 'rendering now' : 'active edits', to: '/?state=In%20Progress' },
    { label: 'For Review', value: forReview, sub: forReview ? 'awaiting approval' : 'nothing pending', to: '/?state=For%20Review' },
    { label: 'Approved', value: approved, sub: 'ready to export', to: '/?state=Approved' },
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
        <Link to="/settings?tab=health" className="home-status-item">
          <span className={`dot ${health.status === 'ok' ? 'dot-ok' : 'dot-bad'}`} />
          <span>{health.status === 'ok' ? 'System healthy' : 'System degraded'}</span>
        </Link>
        <span className="muted">?</span>
        <Link to="/renders" className="home-status-item">{health.active_jobs} active job{health.active_jobs === 1 ? '' : 's'}</Link>
        <span className="muted">?</span>
        <Link to="/settings?tab=providers" className="home-status-item">AI: {providerLabel}</Link>
        <span className="muted">?</span>
        <Link to="/publishing" className="home-status-item">publishing {health.n8n_webhook_configured ? 'on' : 'off'}</Link>
      </div>

      <div className="stat-grid">
        {stats.map((s) => (
          <Link key={s.label} to={s.to} className="stat-card stat-link">
            <div className="stat-value">{s.value}</div>
            <div className="stat-label">{s.label}</div>
            <div className="stat-sub muted">{s.sub}</div>
          </Link>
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
          <p className="muted">Create a production, then link an existing local video (no copy) or upload one.</p>
          <div className="row" style={{ justifyContent: 'center', gap: 8 }}>
            <Link to="/?new=1" className="btn-primary">+ New Project</Link>
            <Link to="/?new=1&amp;link=1" className="secondary">New Project &amp; Link Footage</Link>
          </div>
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
