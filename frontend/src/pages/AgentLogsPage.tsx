import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../api'
import { fmtAgo, jobTypeLabel, loadProjectBundles } from '../lib/aggregate'
import type { ProjectBundle } from '../lib/aggregate'
import type { Job } from '../api'

interface Row {
  job: Job
  bundle: ProjectBundle
}

export default function AgentLogsPage() {
  const [bundles, setBundles] = useState<ProjectBundle[] | null>(null)
  const [error, setError] = useState('')
  const [selected, setSelected] = useState<Row | null>(null)
  const [log, setLog] = useState('')
  const [loadingLog, setLoadingLog] = useState(false)
  const [size, setSize] = useState(0)

  const load = useCallback(async () => {
    try {
      setBundles(await loadProjectBundles())
      setError('')
    } catch (e: any) {
      setError(e.message)
    }
  }, [])

  useEffect(() => {
    load()
  }, [load])

  const fetchLog = useCallback(async (jobId: string) => {
    setLoadingLog(true)
    setError('')
    try {
      const { text, size: s } = await api.jobLog(jobId, 0)
      setLog(text)
      setSize(s)
    } catch (e: any) {
      setLog('')
      setSize(0)
      setError(e.message || 'Could not load job log')
    } finally {
      setLoadingLog(false)
    }
  }, [])

  useEffect(() => {
    if (!selected) return
    fetchLog(selected.job.id)
  }, [selected, fetchLog])

  const rows: Row[] = (bundles ?? [])
    .flatMap((b) => b.jobs.map((job) => ({ job, bundle: b })))
    .sort((a, b) => b.job.created_at.localeCompare(a.job.created_at))

  return (
    <div>
      <div className="page-head">
        <div>
          <h1>Agent Logs</h1>
          <p className="page-sub muted">
            Per-job execution logs from real runs. The Director chat transcript lives in each project&apos;s Agent Box.
          </p>
        </div>
        <button className="secondary" onClick={load}>
          Refresh
        </button>
      </div>

      {error && <p className="error" role="alert">{error}</p>}

      {!bundles ? (
        <div className="empty-state">
          <p className="muted">Loading logs…</p>
        </div>
      ) : rows.length === 0 ? (
        <div className="empty-state">
          <p>No job logs yet.</p>
          <p className="muted">Logs are written per job when a render or QC check runs.</p>
        </div>
      ) : (
        <div className="ws-two">
          <section className="panel">
            <div className="panel-head">
              <span className="panel-title">Runs</span>
            </div>
            <div className="activity-list">
              {rows.map(({ job, bundle }) => (
                <button
                  key={job.id}
                  type="button"
                  className={`activity-row activity-select ${selected?.job.id === job.id ? 'active' : ''}`}
                  onClick={() => setSelected({ job, bundle })}
                >
                  <span className="activity-time muted small">{fmtAgo(job.created_at)}</span>
                  <span className="activity-main">
                    <span className="activity-title">{jobTypeLabel(job.job_type)}</span>{' '}
                    <span className={`badge badge-${job.status}`}>{job.status}</span>
                    <span className="muted small activity-project">
                      {bundle.project.name} · {job.id.slice(0, 8)}
                    </span>
                  </span>
                </button>
              ))}
            </div>
          </section>

          <section className="panel">
            <div className="panel-head">
              <span className="panel-title">Log output</span>
              {selected && (
                <button className="secondary btn-xs" onClick={() => fetchLog(selected.job.id)} disabled={loadingLog}>
                  {loadingLog ? 'Loading…' : 'Reload'}
                </button>
              )}
            </div>
            {!selected ? (
              <p className="muted small">Select a run to read its real job log.</p>
            ) : (
              <>
                <p className="muted small" style={{ marginTop: 0 }}>
                  <Link to={`/projects/${selected.bundle.project.id}`} className="inline-link">
                    {selected.bundle.project.name}
                  </Link>{' '}
                  · {jobTypeLabel(selected.job.job_type)} · {size} bytes
                </p>
                <pre className="log log-tall">{log || (loadingLog ? 'loading…' : 'log is empty')}</pre>
              </>
            )}
          </section>
        </div>
      )}
    </div>
  )
}
