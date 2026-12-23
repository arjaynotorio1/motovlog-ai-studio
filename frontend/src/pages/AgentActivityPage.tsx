import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { fmtAgo, jobTypeLabel, loadProjectBundles } from '../lib/aggregate'
import type { ProjectBundle } from '../lib/aggregate'
import type { Job } from '../api'

interface Row {
  job: Job
  bundle: ProjectBundle
}

export default function AgentActivityPage() {
  const [bundles, setBundles] = useState<ProjectBundle[] | null>(null)
  const [error, setError] = useState('')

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
    const t = setInterval(load, 8000)
    return () => clearInterval(t)
  }, [load])

  const rows: Row[] = (bundles ?? [])
    .flatMap((b) => b.jobs.map((job) => ({ job, bundle: b })))
    .sort((a, b) => b.job.created_at.localeCompare(a.job.created_at))

  return (
    <div>
      <div className="page-head">
        <div>
          <h1>Agent Activity</h1>
          <p className="page-sub muted">
            Real task activity from project job records — the single Director chat runs per project in the Agent Box.
          </p>
        </div>
        <button className="secondary" onClick={load}>
          Refresh
        </button>
      </div>

      {error && <p className="error" role="alert">{error}</p>}

      {!bundles ? (
        <div className="empty-state">
          <p className="muted">Loading activity…</p>
        </div>
      ) : rows.length === 0 ? (
        <div className="empty-state">
          <p>No activity yet.</p>
          <p className="muted">Run a production job or ask the Director in a project&apos;s Agent Box.</p>
        </div>
      ) : (
        <section className="panel">
          <div className="panel-head">
            <span className="panel-title">Recent task runs</span>
          </div>
          <div className="activity-list">
            {rows.map(({ job, bundle }) => (
              <div key={job.id} className="activity-row">
                <span className="activity-time muted small">{fmtAgo(job.created_at)}</span>
                <div className="activity-main">
                  <div>
                    <span className="activity-title">{jobTypeLabel(job.job_type)}</span>{' '}
                    <span className={`badge badge-${job.status}`}>{job.status}</span>
                  </div>
                  <div className="muted small">
                    <Link to={`/projects/${bundle.project.id}`} className="inline-link">
                      {bundle.project.name}
                    </Link>
                    {job.stages.length > 0 && (
                      <>
                        {' · '}
                        {job.stages.map((s) => `${s.name}:${s.status}`).join(' → ')}
                      </>
                    )}
                  </div>
                </div>
                <Link to={`/projects/${bundle.project.id}`} className="muted small">
                  Details →
                </Link>
              </div>
            ))}
          </div>
          <p className="muted small" style={{ marginTop: 10 }}>
            Multi-agent delegation does not exist in this build — specialist roles in the Agent Box are marked as
            planned. Every row above is a real job record.
          </p>
        </section>
      )}
    </div>
  )
}
