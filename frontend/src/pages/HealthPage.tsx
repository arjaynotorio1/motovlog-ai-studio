import { useEffect, useState } from 'react'
import { api } from '../api'
import type { Provider } from '../api'

interface HealthData {
  status: string
  version: string
  suite_tools_path: string
  projects_root: string
  db_ok: boolean
  n8n_webhook_configured: boolean
  timezone: string
  active_jobs: number
  suite_tools_found: boolean
  suite_projects_root_found: boolean
  ffmpeg_found: boolean
  ffprobe_found: boolean
  publish_scheduled: number
  publish_failed: number
  publish_overdue: number
}

export default function HealthPage({ embedded = false }: { embedded?: boolean }) {
  const [health, setHealth] = useState<HealthData | null>(null)
  const [providers, setProviders] = useState<Provider[] | null>(null)
  const [diag, setDiag] = useState<any | null>(null)
  const [error, setError] = useState('')

  useEffect(() => {
    let stopped = false
    const load = async () => {
      try {
        const h = (await api.health()) as unknown as HealthData
        if (!stopped) setHealth(h)
        try {
          const p = await api.listProviders()
          if (!stopped) setProviders(p.providers)
        } catch {
          if (!stopped) setProviders([])
        }
        try {
          const d = await api.healthDiagnostics()
          if (!stopped) setDiag(d)
        } catch { /* diag optional */ }
      } catch (e: any) {
        if (!stopped) setError(e.message)
      }
    }
    load()
    const t = setInterval(load, 5000)
    return () => {
      stopped = true
      clearInterval(t)
    }
  }, [])

  if (error) return <p className="error" role="alert">{error}</p>
  if (!health) return <p className="muted">Loading…</p>

  const checks: { label: string; ok: boolean; detail?: string }[] = [
    { label: 'Backend', ok: health.status === 'ok', detail: `v${health.version}` },
    { label: 'Database (SQLite)', ok: health.db_ok },
    { label: 'Suite tools', ok: health.suite_tools_found, detail: health.suite_tools_path },
    { label: 'Projects root', ok: health.suite_projects_root_found, detail: health.projects_root },
    { label: 'FFmpeg', ok: health.ffmpeg_found },
    { label: 'FFprobe', ok: health.ffprobe_found },
    { label: 'GPU encoder', ok: Boolean(diag?.gpu?.nvenc), detail: diag ? (diag.gpu.nvenc ? 'NVENC available (CUVID decode + NVENC encode, CPU fallback)' : diag.gpu.proxy_pipeline) : 'checking?' },
    {
      label: 'n8n webhook',
      ok: health.n8n_webhook_configured,
      detail: health.n8n_webhook_configured ? 'configured' : 'not configured',
    },
  ]

  const publishStats = [
    { label: 'Scheduled', value: health.publish_scheduled },
    { label: 'Failed', value: health.publish_failed },
    { label: 'Overdue', value: health.publish_overdue },
    { label: 'Active renders', value: health.active_jobs },
  ]

  const activeProvider = providers?.find((p) => p.enabled && p.api_key_set) ?? null
  const notInstrumented = (
    <span className="chip" title="No telemetry endpoint exists in this build">Unavailable</span>
  )

  return (
    <div>
      {!embedded && (
        <div className="page-head">
          <div>
            <h1>System Health</h1>
            <p className="page-sub muted">Live status of platform components. Refreshes every 5 seconds.</p>
          </div>
        </div>
      )}

      <div className="stat-grid">
        {publishStats.map((s) => (
          <div key={s.label} className="stat-card">
            <div
              className={`stat-value ${
                s.value > 0 && (s.label === 'Failed' || s.label === 'Overdue') ? 'stat-warn' : ''
              }`}
            >
              {s.value}
            </div>
            <div className="stat-label">{s.label}</div>
          </div>
        ))}
      </div>

      <div className="ws-two">
        <section className="panel">
          <div className="panel-head">
            <span className="panel-title">Component checks</span>
          </div>
          <div className="health-list">
            {checks.map((c) => (
              <div key={c.label} className="health-row">
                <span>{c.label}</span>
                <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  {c.detail && (
                    <span className="muted" style={{ fontSize: 'var(--font-xs)' }}>
                      {c.detail}
                    </span>
                  )}
                  <span className={`dot ${c.ok ? 'dot-ok' : 'dot-bad'}`} />
                </span>
              </div>
            ))}
          </div>
        </section>

        <div className="ws-col">
          <section className="panel">
            <div className="panel-head">
              <span className="panel-title">Environment</span>
            </div>
            <div className="health-list">
              <div className="health-row">
                <span>Timezone</span>
                <span className="muted">{health.timezone}</span>
              </div>
              <div className="health-row">
                <span>Suite path</span>
                <span className="muted mono" style={{ fontSize: 'var(--font-xs)' }}>
                  {health.suite_tools_path}
                </span>
              </div>
              <div className="health-row">
                <span>Projects root</span>
                <span className="muted mono" style={{ fontSize: 'var(--font-xs)' }}>
                  {health.projects_root}
                </span>
              </div>
              <div className="health-row">
                <span>n8n editor</span>
                <a href="http://127.0.0.1:5678" target="_blank" rel="noreferrer" className="muted">
                  http://127.0.0.1:5678 ↗
                </a>
              </div>
            </div>
          </section>

          <section className="panel">
            <div className="panel-head">
              <span className="panel-title">AI runtime</span>
            </div>
            <div className="health-list">
              <div className="health-row">
                <span>Provider</span>
                <span className="muted">
                  {providers === null
                    ? 'checking…'
                    : activeProvider
                      ? `${activeProvider.display} · ${activeProvider.model}`
                      : 'not configured'}
                </span>
              </div>
              <div className="health-row">
                <span>n8n publishing</span>
                <span className={`badge ${health.n8n_webhook_configured ? 'badge-succeeded' : ''}`}>
                  {health.n8n_webhook_configured ? 'enabled for this session' : 'off (opt-in)'}
                </span>
              </div>
            </div>
          </section>

          <section className="panel">
            <div className="panel-head">
              <span className="panel-title">Diagnostics</span>
            </div>
            <div className="health-list">
              <div className="health-row"><span>Migration version</span><span className="mono small">{diag?.alembic_version || '?'}</span></div>
              <div className="health-row"><span>Cache size</span><span>{diag?.cache ? `${(diag.cache.total_size_bytes / 1048576).toFixed(1)} MB ? ${diag.cache.total_files} files` : '?'}</span></div>
              <div className="health-row"><span>Recent job errors</span><span>{diag?.recent_errors ? diag.recent_errors.length : '?'}</span></div>
              {(diag?.recent_errors || []).slice(0, 5).map((err: any) => (
                <div key={err.job_id} className="health-row">
                  <span className="mono small">{err.job_id.slice(0, 8)} ? {err.job_type}</span>
                  <span className="muted small">{String(err.error || '').slice(0, 90)}</span>
                </div>
              ))}
              {(diag?.providers || []).map((p: any) => (
                <div key={p.id} className="health-row">
                  <span>{p.display}</span>
                  <span className="muted small">{p.enabled && p.api_key_set ? 'Active' : p.api_key_set ? 'Key stored' : 'Not configured'} ? vision {p.supports_vision ? 'supported' : 'no'}</span>
                </div>
              ))}
            </div>
            <a className="secondary btn-xs" href="/api/health/diagnostics" target="_blank" rel="noreferrer" download="ai-vid-diagnostics.json" style={{ display: 'inline-block', marginTop: 8 }}>Export diagnostics JSON</a>
          </section>

          <section className="panel">
            <div className="panel-head">
              <span className="panel-title">Resource monitor</span>
            </div>
            <div className="health-list">
              {['GPU utilization', 'CPU utilization', 'RAM usage', 'VRAM usage'].map((label) => (
                <div key={label} className="health-row">
                  <span>{label}</span>
                  {notInstrumented}
                </div>
              ))}
            </div>
            <p className="muted small" style={{ marginTop: 8 }}>
              No resource telemetry endpoint exists in this build — values are not estimated or hard-coded.
            </p>
          </section>
        </div>
      </div>
    </div>
  )
}
