import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { fmtAgo, jobTypeLabel, loadProjectBundles } from '../lib/aggregate'
import { api } from '../api'
import type { ProjectBundle } from '../lib/aggregate'
import type { Job } from '../api'

interface Row {
  job: Job
  bundle: ProjectBundle
}

const STAGE_LABELS: Record<string, string> = {
  probe: 'Probe media',
  fast_run: 'Cut, grade & mix',
  validate: 'Validate output',
  qc_measure: 'QC measurement',
  validate_qc: 'Validate QC report',
}

export default function ProductionJobsPage() {
  const [bundles, setBundles] = useState<ProjectBundle[] | null>(null)
  const [history, setHistory] = useState<{ project: string; projectId: string; renders: Record<string, any>[] }[]>([])
  const [historyError, setHistoryError] = useState('')
  const [error, setError] = useState('')

  const load = useCallback(async () => {
    try {
      const b = await loadProjectBundles()
      setBundles(b)
      setError('')
      const rows = await Promise.all(b.map(async (bundle) => {
        try {
          const res = await api.getRenderHistory(bundle.project.id)
          return { project: bundle.project.name, projectId: bundle.project.id, renders: res.renders || [] }
        } catch {
          return { project: bundle.project.name, projectId: bundle.project.id, renders: [] }
        }
      }))
      setHistory(rows.filter((r) => r.renders.length > 0))
      setHistoryError('')
    } catch (e: any) {
      setError(e.message)
      setHistoryError(e.message)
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

  const queued = rows.filter((r) => r.job.status === 'queued').length
  const running = rows.filter((r) => r.job.status === 'running').length
  const completed = rows.filter((r) => r.job.status === 'succeeded').length
  const latestRow = rows[0]

  const stats = [
    { label: 'Queued', value: queued, dot: 'amber' },
    { label: 'Running', value: running, dot: 'purple' },
    { label: 'Completed', value: completed, dot: 'green' },
  ]

  return (
    <div>
      <div className="page-head">
        <div>
          <h1>Production jobs</h1>
          <p className="page-sub muted">Queued and active work from supported project/job records.</p>
        </div>
        <button className="secondary" onClick={load}>
          Refresh
        </button>
      </div>

      {error && <p className="error" role="alert">{error}</p>}

      <div className="ws-two jobs-layout">
        <section className="panel">
          <div className="panel-head">
            <span className="panel-title">Production jobs</span>
          </div>
          <div className="job-stat-row">
            {stats.map((s) => (
              <div key={s.label} className="job-stat">
                <span className="job-stat-label">{s.label}</span>
                <span className="job-stat-value">{String(s.value).padStart(2, '0')}</span>
                <span className={`pc-dot tone-${s.dot} job-stat-dot`} />
              </div>
            ))}
          </div>

          {!bundles ? (
            <p className="muted small">Loading jobs…</p>
          ) : rows.length === 0 ? (
            <p className="muted small">No production jobs yet. Run a job from a project workspace.</p>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>Job / project</th>
                  <th>Type</th>
                  <th>Status</th>
                  <th>Started</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {rows.map(({ job, bundle }) => (
                  <tr key={job.id}>
                    <td>
                      <Link to={`/projects/${bundle.project.id}`} className="inline-link">
                        {bundle.project.name}
                      </Link>
                      <div className="muted small mono">{job.id.slice(0, 8)}</div>
                    </td>
                    <td>{jobTypeLabel(job.job_type)}</td>
                    <td>
                      <span className={`badge badge-${job.status}`}>{job.status}</span>
                    </td>
                    <td className="small">
                      {job.status === 'queued' ? 'Waiting' : fmtAgo(job.started_at ?? job.created_at)}
                    </td>
                    <td>
                      <Link to={`/projects/${bundle.project.id}`} className="muted small">
                        Details →
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>

        <section className="panel">
          <div className="panel-head">
            <span className="panel-title">Latest job pipeline</span>
          </div>
          {!latestRow ? (
            <p className="muted small">No job yet — pipeline stages appear once a render runs.</p>
          ) : (
            <>
              <p className="muted small" style={{ marginTop: 0 }}>
                <Link to={`/projects/${latestRow.bundle.project.id}`} className="inline-link">
                  {latestRow.bundle.project.name}
                </Link>{' '}
                · {jobTypeLabel(latestRow.job.job_type)} ·{' '}
                <span className={`badge badge-${latestRow.job.status}`}>{latestRow.job.status}</span>
              </p>
              {latestRow.job.stages.length === 0 ? (
                <p className="muted small">Stages have not started for this job.</p>
              ) : (
                <div className="pipeline-steps">
                  {latestRow.job.stages.map((s) => {
                    const state =
                      s.status === 'succeeded'
                        ? 'done'
                        : s.status === 'running'
                          ? 'active'
                          : s.status === 'failed'
                            ? 'failed'
                            : 'pending'
                    return (
                      <div key={s.name} className={`pipe-step pipe-${state}`}>
                        <span className="pipe-icon" aria-hidden="true">
                          {state === 'done' ? '✓' : state === 'active' ? '●' : state === 'failed' ? '✕' : '○'}
                        </span>
                        <div>
                          <div className="pipe-title">{STAGE_LABELS[s.name] ?? s.name}</div>
                          <div className="pipe-note">
                            {s.status}
                            {s.status === 'failed' && s.error_details ? ` — ${s.error_details.split('\n')[0]}` : ''}
                          </div>
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </>
          )}
          <p className="muted small" style={{ marginTop: 10 }}>
            Aggregated from each project&apos;s real job records — there is no global jobs endpoint in this build.
          </p>
        </section>
      </div>

      <section className="panel" style={{ marginTop: 14 }}>
        <div className="panel-head">
          <span className="panel-title">Render history (all revisions, QC, approvals, exports)</span>
          <button type="button" className="secondary btn-xs" onClick={() => void load()}>Refresh history</button>
        </div>
        {historyError && <p className="error small" role="alert">{historyError}</p>}
        {history.length === 0 ? (
          <p className="muted small">No final renders yet. Render a timeline to populate the unified history.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Project / revision</th>
                <th>Lifecycle</th>
                <th>Revision</th>
                <th>QC</th>
                <th>Approval / export</th>
                <th>Created</th>
              </tr>
            </thead>
            <tbody>
              {history.flatMap((h) => h.renders.map((r) => (
                <tr key={`${h.projectId}-${r.artifact_id}`}>
                  <td>
                    <Link to={`/projects/${h.projectId}`} className="inline-link">{h.project}</Link>
                    <div className="muted small mono">{String(r.artifact_id || '').slice(0, 8)}</div>
                  </td>
                  <td><span className={`badge badge-${r.lifecycle === 'Exported' || r.lifecycle === 'Approved' ? 'succeeded' : r.lifecycle === 'Changes Requested' ? 'failed' : 'running'}`}>{String(r.lifecycle || 'Ready for Review')}</span></td>
                  <td className="small">{r.revision_id != null ? `rev ${r.revision_id}` : '-'}</td>
                  <td className="small">
                    {r.qc ? `${r.qc.status} (${r.qc.overall_score ?? '-'})${r.qc.blockers?.length ? ` - ${r.qc.blockers.length} blocker(s)` : ''}` : 'not measured'}
                  </td>
                  <td className="small">
                    {r.approval ? `${r.approval.decision} by ${r.approval.actor}` : 'pending'}
                    {r.exported ? <div className="muted">exported {String(r.exported.path || '').split(/[\\/]/).pop()}</div> : null}
                  </td>
                  <td className="small">{fmtAgo(r.created_at)}</td>
                </tr>
              )))}
            </tbody>
          </table>
        )}
      </section>
    </div>
  )
}
