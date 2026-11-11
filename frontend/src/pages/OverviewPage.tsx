import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../api'
import type { Project } from '../api'

interface HealthData {
  status: string
  active_jobs: number
  publish_scheduled: number
  publish_failed: number
  publish_overdue: number
  n8n_webhook_configured: boolean
  suite_tools_found: boolean
  ffmpeg_found: boolean
  db_ok: boolean
  timezone: string
}

export default function OverviewPage() {
  const [projects, setProjects] = useState<Project[]>([])
  const [health, setHealth] = useState<HealthData | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    const load = async () => {
      try {
        const [p, h] = await Promise.all([
          api.listProjects(),
          api.health() as Promise<unknown>,
        ])
        setProjects(p.projects)
        setHealth(h as HealthData)
      } catch (e: any) {
        setError(e.message)
      }
    }
    load()
    const t = setInterval(load, 10000)
    return () => clearInterval(t)
  }, [])

  if (error) return <p className="error">{error}</p>
  if (!health) return <p className="muted">Loading…</p>

  const activeCount = projects.length
  const inProduction = health.active_jobs
  const recent = [...projects]
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
    .slice(0, 5)

  const stats = [
    { label: 'Active projects', value: activeCount, sub: `${recent.length} recently updated` },
    { label: 'In production', value: inProduction, sub: inProduction > 0 ? 'renders running' : 'idle' },
    {
      label: 'Publishing',
      value: health.publish_scheduled,
      sub: health.n8n_webhook_configured ? 'enabled' : 'disabled',
    },
    { label: 'System', value: health.status === 'ok' ? 'OK' : '!', sub: health.db_ok ? 'database ready' : 'db issue' },
  ]

  return (
    <div className="overview">
      <div className="overview-header">
        <div>
          <h1>Production overview</h1>
          <p className="muted">Your creative pipeline at a glance.</p>
        </div>
        <Link to="/" className="btn btn-primary">+ New production</Link>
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

      <div className="overview-columns">
        <div className="overview-main">
          <h2>Recent projects</h2>
          {recent.length === 0 ? (
            <p className="muted">No projects yet. <Link to="/">Create your first production</Link>.</p>
          ) : (
            <div className="recent-list">
              {recent.map((p) => (
                <Link key={p.id} to={`/projects/${p.id}`} className="recent-item">
                  <div className="recent-name">{p.name}</div>
                  <div className="recent-meta muted">
                    {p.platform} · {p.duration_s}s target
                  </div>
                  <span className={`badge badge-${p.status === 'ready' ? 'succeeded' : p.status === 'error' ? 'failed' : ''}`}>
                    {p.status}
                  </span>
                </Link>
              ))}
            </div>
          )}
          <p className="muted" style={{ marginTop: 12 }}>
            <Link to="/">View all projects →</Link>
          </p>
        </div>

        <div className="overview-side">
          <h2>System health</h2>
          <div className="health-list">
            <div className="health-row">
              <span>Backend</span>
              <span className={`dot ${health.status === 'ok' ? 'dot-ok' : 'dot-bad'}`} />
            </div>
            <div className="health-row">
              <span>Database</span>
              <span className={`dot ${health.db_ok ? 'dot-ok' : 'dot-bad'}`} />
            </div>
            <div className="health-row">
              <span>Suite tools</span>
              <span className={`dot ${health.suite_tools_found ? 'dot-ok' : 'dot-bad'}`} />
            </div>
            <div className="health-row">
              <span>FFmpeg</span>
              <span className={`dot ${health.ffmpeg_found ? 'dot-ok' : 'dot-bad'}`} />
            </div>
            <div className="health-row">
              <span>Publishing</span>
              <span className={`badge ${health.n8n_webhook_configured ? 'badge-succeeded' : ''}`}>
                {health.n8n_webhook_configured ? 'on' : 'off'}
              </span>
            </div>
            {health.publish_failed > 0 && (
              <div className="health-row health-warn">
                <span>Failed publishes</span>
                <span className="badge badge-failed">{health.publish_failed}</span>
              </div>
            )}
            {health.publish_overdue > 0 && (
              <div className="health-row health-warn">
                <span>Overdue publishes</span>
                <span className="badge badge-cancelled">{health.publish_overdue}</span>
              </div>
            )}
          </div>
          <p className="muted" style={{ marginTop: 12, fontSize: 'var(--font-xs)' }}>
            Timezone: {health.timezone} · Polling every 10 s
          </p>
        </div>
      </div>
    </div>
  )
}
