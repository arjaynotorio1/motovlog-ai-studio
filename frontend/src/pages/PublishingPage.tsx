import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../api'
import type { Project, PublishJob } from '../api'
import { fmtDate } from '../lib/aggregate'

interface Row {
  project: Project
  job: PublishJob
}

export default function PublishingPage() {
  const [rows, setRows] = useState<Row[] | null>(null)
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    try {
      const { projects } = await api.listProjects()
      const per = await Promise.all(
        projects.map(async (project) => {
          const r = await api.listPublishJobs(project.id).catch(() => ({ publish_jobs: [] as PublishJob[] }))
          return r.publish_jobs.map((job) => ({ project, job }))
        }),
      )
      setRows(per.flat().sort((a, b) => b.job.created_at.localeCompare(a.job.created_at)))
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

  return (
    <div>
      <div className="page-head">
        <div>
          <h1>Publishing</h1>
          <p className="page-sub muted">
            Opt-in publishing requests across projects. The connected n8n workflow is a stub until OAuth and a real
            upload are verified.
          </p>
        </div>
        <button className="secondary" onClick={load}>
          Refresh
        </button>
      </div>

      {error && <p className="error" role="alert">{error}</p>}

      {!rows ? (
        <div className="empty-state">
          <p className="muted">Loading publish requests…</p>
        </div>
      ) : rows.length === 0 ? (
        <div className="empty-state">
          <p>No publish requests yet.</p>
          <p className="muted">
            Open a project, approve its latest final, then use the Publish panel (dry run first).
          </p>
        </div>
      ) : (
        <section className="panel">
          <div className="panel-head">
            <span className="panel-title">Publish requests</span>
          </div>
          <table>
            <thead>
              <tr>
                <th>Project</th>
                <th>Mode</th>
                <th>Platforms / results</th>
                <th>Status</th>
                <th>Scheduled / submitted</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ project, job }) => (
                <tr key={job.id}>
                  <td>
                    <Link to={`/projects/${project.id}`} className="inline-link">
                      {project.name}
                    </Link>
                  </td>
                  <td>{job.mode}</td>
                  <td className="small">
                    {job.results.map((r) => (
                      <div key={r.platform}>
                        {r.platform}: <b>{r.state}</b>
                        {r.external_id ? ` (${r.external_id})` : ''}
                      </div>
                    ))}
                  </td>
                  <td>
                    <span
                      className={`badge badge-${
                        ['submitted', 'dry_run'].includes(job.status)
                          ? 'succeeded'
                          : job.status === 'failed'
                            ? 'failed'
                            : job.status === 'scheduled'
                              ? 'running'
                              : ''
                      }`}
                    >
                      {job.status}
                    </span>
                    {job.last_error && <div className="stage-error">{job.last_error.slice(0, 200)}</div>}
                  </td>
                  <td className="small">
                    {job.scheduled_at ? fmtDate(job.scheduled_at) : job.submitted_at ? fmtDate(job.submitted_at) : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="muted small" style={{ marginTop: 10 }}>
            Actions (retry, cancel, dry run, publish now) stay on each project&apos;s Publish panel. Publishing remains
            opt-in per launch and requires an approved artifact.
          </p>
        </section>
      )}
    </div>
  )
}
