import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { api } from '../api'
import type { Approval, Artifact, Job, MediaAsset, Project } from '../api'
import ChatPanel from './ChatPanel'
import PublishPanel from './PublishPanel'

const STAGE_LABELS: Record<string, string> = {
  probe: 'Probe media',
  fast_run: 'Cut, grade & mix (run_fast)',
  validate: 'Validate output',
  qc_measure: 'QC measurement',
  validate_qc: 'Validate QC report',
}

function fmtBytes(n: number | null | undefined): string {
  if (n == null) return '—'
  if (n > 1e9) return `${(n / 1e9).toFixed(2)} GB`
  if (n > 1e6) return `${(n / 1e6).toFixed(1)} MB`
  if (n > 1e3) return `${(n / 1e3).toFixed(0)} KB`
  return `${n} B`
}

function versionOf(path: string): string {
  const m = path.match(/\/(v\d+)\//i)
  return m ? m[1] : ''
}

export default function ProjectPage() {
  const { id } = useParams<{ id: string }>()
  const [project, setProject] = useState<Project | null>(null)
  const [assets, setAssets] = useState<MediaAsset[]>([])
  const [jobs, setJobs] = useState<Job[]>([])
  const [artifacts, setArtifacts] = useState<Artifact[]>([])
  const [approvals, setApprovals] = useState<Approval[]>([])
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const [mediaPath, setMediaPath] = useState('')
  const [importing, setImporting] = useState(false)
  const [uploadingFootage, setUploadingFootage] = useState(false)

  const [duration, setDuration] = useState(45)
  const [pace, setPace] = useState('medium')
  const [musicMode, setMusicMode] = useState('none')
  const [musicPath, setMusicPath] = useState('')
  const [musicFileName, setMusicFileName] = useState('')
  const [uploadingMusic, setUploadingMusic] = useState(false)
  const [launching, setLaunching] = useState(false)

  const [logText, setLogText] = useState('')
  const logJobRef = useRef<string | null>(null)
  const logOffsetRef = useRef(0)
  const logBoxRef = useRef<HTMLPreElement>(null)
  const [followJobId, setFollowJobId] = useState<string | null>(null)

  const [qcReport, setQcReport] = useState<Record<string, unknown> | null>(null)
  const [approveNotes, setApproveNotes] = useState('')

  const loadAll = useCallback(async () => {
    if (!id) return
    try {
      const p = await api.getProject(id)
      setProject(p)
      const m = await api.listMedia(id)
      setAssets(m.assets)
      const j = await api.listJobs(id)
      setJobs(j.jobs)
      const a = await api.listArtifacts(id)
      setArtifacts(a.artifacts)
      const ap = await api.listApprovals(id)
      setApprovals(ap.approvals)
    } catch (e: any) {
      setError(e.message)
    }
  }, [id])

  useEffect(() => {
    loadAll()
  }, [loadAll])

  const activeJob = jobs.find((j) => j.status === 'queued' || j.status === 'running') ?? null

  useEffect(() => {
    if (!activeJob) return
    setFollowJobId(activeJob.id)
    const t = setInterval(async () => {
      const j = await api.getJob(activeJob.id).catch(() => null)
      if (j) {
        setJobs((prev) => prev.map((x) => (x.id === j.id ? j : x)))
        if (j.status !== 'queued' && j.status !== 'running') loadAll()
      }
    }, 1500)
    return () => clearInterval(t)
  }, [activeJob?.id, loadAll])

  useEffect(() => {
    if (!followJobId) return
    if (logJobRef.current !== followJobId) {
      logJobRef.current = followJobId
      logOffsetRef.current = 0
      setLogText('')
    }
    const t = setInterval(async () => {
      const { text } = await api.jobLog(followJobId, logOffsetRef.current)
      if (text) {
        logOffsetRef.current += new TextEncoder().encode(text).length
        setLogText((prev) => (prev + text).slice(-200000))
        requestAnimationFrame(() => {
          if (logBoxRef.current) logBoxRef.current.scrollTop = logBoxRef.current.scrollHeight
        })
      }
    }, 1500)
    return () => clearInterval(t)
  }, [followJobId])

  useEffect(() => {
    const qcArt = [...artifacts]
      .filter((a) => a.type === 'qc_report')
      .sort((a, b) => b.created_at.localeCompare(a.created_at))[0]
    if (qcArt) api.qcReport(qcArt.id).then(setQcReport)
    else setQcReport(null)
  }, [artifacts])

  async function onFootagePicked(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file || !id) return
    setUploadingFootage(true)
    setError('')
    setNotice('')
    try {
      const asset = await api.uploadFootage(id, file)
      setNotice(`Imported ${asset.filename}${asset.has_audio ? '' : ' — WARNING: no audio track'}`)
      await loadAll()
    } catch (e: any) {
      setError(e.message)
    } finally {
      setUploadingFootage(false)
    }
  }

  async function importMedia(e: React.FormEvent) {
    e.preventDefault()
    if (!id || !mediaPath.trim()) return
    setImporting(true)
    setError('')
    setNotice('')
    try {
      const asset = await api.importMedia(id, mediaPath.trim())
      setNotice(`Imported ${asset.filename}${asset.has_audio ? '' : ' — WARNING: no audio track'}`)
      setMediaPath('')
      await loadAll()
    } catch (e: any) {
      setError(e.message)
    } finally {
      setImporting(false)
    }
  }

  async function onMusicPicked(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file || !id) return
    setUploadingMusic(true)
    setError('')
    setNotice('')
    try {
      const up = await api.uploadMusic(id, file)
      setMusicPath(up.managed_path)
      setMusicFileName(up.filename)
      setNotice(`Uploaded ${up.filename}`)
    } catch (e: any) {
      setError(e.message)
    } finally {
      setUploadingMusic(false)
    }
  }

  async function launchJob(e: React.FormEvent) {
    e.preventDefault()
    if (!id) return
    setLaunching(true)
    setError('')
    setNotice('')
    try {
      const options: Record<string, unknown> = { duration_s: duration, pace, music_mode: musicMode }
      if (musicMode !== 'none') options.music_path = musicPath.trim()
      const j = await api.createJob(id, { job_type: 'fast_reel', options })
      setFollowJobId(j.id)
      await loadAll()
    } catch (e: any) {
      setError(e.message)
    } finally {
      setLaunching(false)
    }
  }

  async function runQc(artifactId: string) {
    if (!id) return
    setError('')
    try {
      const j = await api.createJob(id, { job_type: 'qc_check', options: { artifact_id: artifactId } })
      setFollowJobId(j.id)
      await loadAll()
    } catch (e: any) {
      setError(e.message)
    }
  }

  async function decide(artifactId: string, decision: 'approved' | 'rejected') {
    if (!id) return
    setError('')
    setNotice('')
    try {
      await api.approve(id, artifactId, decision, approveNotes.trim() || undefined)
      setApproveNotes('')
      setNotice(`Artifact ${decision}`)
      await loadAll()
    } catch (e: any) {
      setError(e.message)
    }
  }

  async function retry(jobId: string) {
    setError('')
    try {
      const j = await api.retryJob(jobId)
      setFollowJobId(j.id)
      await loadAll()
    } catch (e: any) {
      setError(e.message)
    }
  }

  async function cancel() {
    if (!activeJob) return
    try {
      await api.cancelJob(activeJob.id)
    } catch (e: any) {
      setError(e.message)
    }
  }

  if (!project) return <p className="muted">Loading…</p>

  const latestFinal = [...artifacts]
    .filter((a) => a.type === 'final_video')
    .sort((a, b) => b.created_at.localeCompare(a.created_at))[0]
  const busy = activeJob !== null

  const approvalFor = (artifactId: string) =>
    approvals.find((ap) => ap.artifact_id === artifactId)

  return (
    <div>
      <p>
        <Link to="/">← Projects</Link>
      </p>
      <h1>{project.name}</h1>
      <p className="muted mono">{project.root_path}</p>
      {project.suite && !project.suite.error && (
        <p className="muted">
          suite stage: {project.suite.stage} · sources: {project.suite.source_media_count}
        </p>
      )}

      {error && <p className="error">{error}</p>}
      {notice && <p className="notice">{notice}</p>}

      <section className="card">
        <h2>Footage</h2>
        <div className="row">
          <label className="file-pick">
            <input
              type="file"
              accept="video/mp4,video/quicktime,video/x-matroska,video/webm,.mp4,.mov,.m4v,.mkv,.webm"
              onChange={onFootagePicked}
              disabled={uploadingFootage || busy}
            />
          </label>
          <span className="muted small">
            {uploadingFootage ? 'uploading clip — large files can take a while…' : '…or import by path below (file is copied into INPUT/, original untouched)'}
          </span>
        </div>
        <form className="row" onSubmit={importMedia}>
          <input
            placeholder="E:\footage\ride01.mp4"
            value={mediaPath}
            onChange={(e) => setMediaPath(e.target.value)}
          />
          <button disabled={importing || busy}>{importing ? 'Importing…' : 'Import by path'}</button>
        </form>
        {assets.length === 0 ? (
          <p className="muted">No footage imported yet.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>File</th>
                <th>Size</th>
                <th>Duration</th>
                <th>Resolution</th>
                <th>Audio</th>
              </tr>
            </thead>
            <tbody>
              {assets.map((a) => (
                <tr key={a.id}>
                  <td>{a.filename}</td>
                  <td>{fmtBytes(a.size_bytes)}</td>
                  <td>{a.probe ? `${Number(a.probe.duration).toFixed(1)}s` : '—'}</td>
                  <td>{a.probe ? `${a.probe.width}×${a.probe.height}` : '—'}</td>
                  <td>{a.has_audio === null ? '—' : a.has_audio ? 'yes' : 'NO'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="card">
        <h2>New production job</h2>
        <form className="row" onSubmit={launchJob}>
          <label>
            duration
            <input
              type="number"
              min={5}
              max={90}
              value={duration}
              onChange={(e) => setDuration(Number(e.target.value))}
            />
          </label>
          <label>
            pace
            <select value={pace} onChange={(e) => setPace(e.target.value)}>
              <option value="slow">slow</option>
              <option value="medium">medium</option>
              <option value="fast">fast</option>
            </select>
          </label>
          <label>
            music
            <select value={musicMode} onChange={(e) => setMusicMode(e.target.value)}>
              <option value="none">no music</option>
              <option value="licensed">licensed (burn in)</option>
              <option value="commercial">commercial (add in-app later)</option>
            </select>
          </label>
          {musicMode !== 'none' && (
            <>
              <label>
                music file
                <input type="file" accept="audio/*,.mp3,.wav,.m4a,.aac,.flac,.ogg" onChange={onMusicPicked} disabled={uploadingMusic} />
              </label>
              <label>
                or track path
                <input
                  placeholder="E:\music\track.mp3"
                  value={musicPath}
                  onChange={(e) => {
                    setMusicPath(e.target.value)
                    setMusicFileName('')
                  }}
                />
              </label>
              {uploadingMusic && <span className="muted">uploading…</span>}
              {!uploadingMusic && musicFileName && (
                <span className="notice">using uploaded: {musicFileName}</span>
              )}
            </>
          )}
          <button disabled={launching || busy || assets.length === 0}>
            {launching ? 'Launching…' : 'Run fast reel'}
          </button>
        </form>
      </section>

      <section className="card">
        <h2>Job history</h2>
        {jobs.length === 0 ? (
          <p className="muted">No jobs yet.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Started</th>
                <th>Type</th>
                <th>Status</th>
                <th>Stages</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {[...jobs]
                .sort((a, b) => b.created_at.localeCompare(a.created_at))
                .map((j) => (
                  <tr key={j.id} className={activeJob?.id === j.id ? 'row-active' : ''}>
                    <td className="small">
                      {new Date(j.started_at ?? j.created_at).toLocaleTimeString()}
                    </td>
                    <td>{j.job_type}</td>
                    <td>
                      <span className={`badge badge-${j.status}`}>{j.status}</span>
                      {j.status === 'failed' && (
                        <div className="stage-error">{j.error?.slice(0, 300)}</div>
                      )}
                    </td>
                    <td className="small">
                      {j.stages.map((s) => (
                        <span key={s.name} className={`stage-inline stage-${s.status}`}>
                          {STAGE_LABELS[s.name] ?? s.name}
                        </span>
                      ))}
                    </td>
                    <td>
                      {j.status === 'queued' || j.status === 'running' ? (
                        <button className="secondary" onClick={cancel}>
                          Cancel
                        </button>
                      ) : (
                        <button className="secondary" onClick={() => retry(j.id)}>
                          {j.status === 'succeeded' ? 'Run again' : 'Retry'}
                        </button>
                      )}
                      <button
                        className="secondary"
                        onClick={() => {
                          setFollowJobId(j.id)
                          logOffsetRef.current = 0
                          setLogText('')
                        }}
                      >
                        Log
                      </button>
                    </td>
                  </tr>
                ))}
            </tbody>
          </table>
        )}
        {(activeJob || logText) && (
          <div className="job-panel">
            <div className="row">
              <span className="muted mono">log: {followJobId?.slice(0, 8)}</span>
              {activeJob && activeJob.cancel_requested && (
                <span className="muted">cancelling…</span>
              )}
            </div>
            {activeJob && (
              <div className="stages">
                {(activeJob.stages.length
                  ? activeJob.stages
                  : (activeJob.job_type === 'qc_check'
                      ? ['qc_measure', 'validate_qc']
                      : ['probe', 'fast_run', 'validate']
                    ).map((n) => ({
                      name: n,
                      status: 'pending',
                      attempt: 1,
                      started_at: null,
                      finished_at: null,
                      error_details: null,
                    }))
                ).map((s, i) => (
                  <div key={i} className={`stage stage-${s.status}`}>
                    <span className="stage-dot" />
                    {STAGE_LABELS[s.name] ?? s.name}
                    {s.status === 'failed' && s.error_details && (
                      <pre className="stage-error">{s.error_details}</pre>
                    )}
                  </div>
                ))}
              </div>
            )}
            <pre ref={logBoxRef} className="log">
              {logText || 'log appears here while the job runs…'}
            </pre>
          </div>
        )}
      </section>

      <section className="card">
        <h2>Artifacts &amp; review</h2>
        {artifacts.length === 0 ? (
          <p className="muted">No artifacts yet.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Type</th>
                <th>Ver</th>
                <th>Size</th>
                <th>Validation</th>
                <th>Review</th>
              </tr>
            </thead>
            <tbody>
              {[...artifacts]
                .sort((a, b) => b.created_at.localeCompare(a.created_at))
                .map((a) => {
                  const ap = approvalFor(a.id)
                  const video = a.type === 'final_video' || a.type === 'master_mix'
                  return (
                    <tr key={a.id}>
                      <td>
                        {a.type}
                        {a.id === latestFinal?.id && <span className="muted"> (latest)</span>}
                      </td>
                      <td className="mono small">{versionOf(a.path)}</td>
                      <td>{fmtBytes(a.size_bytes)}</td>
                      <td>
                        <span className={`badge badge-${a.validation}`}>{a.validation}</span>
                      </td>
                      <td>
                        {video && !ap && (
                          <span className="row">
                            <button className="secondary" onClick={() => decide(a.id, 'approved')}>
                              Approve
                            </button>
                            <button className="secondary" onClick={() => decide(a.id, 'rejected')}>
                              Reject
                            </button>
                          </span>
                        )}
                        {ap && (
                          <span className={`badge badge-${ap.decision}`}>
                            {ap.decision}
                            {ap.file_status !== 'intact' && ` · file ${ap.file_status}`}
                          </span>
                        )}
                      </td>
                    </tr>
                  )
                })}
            </tbody>
          </table>
        )}
        <label className="notes-label">
          review notes (attached to the next Approve/Reject)
          <input
            placeholder="e.g. look matches the reference, pacing holds"
            value={approveNotes}
            onChange={(e) => setApproveNotes(e.target.value)}
          />
        </label>

        {latestFinal && (
          <div>
            <h3>Preview (latest final)</h3>
            <video controls src={`/api/artifacts/${latestFinal.id}/preview`} className="preview" />
            <p className="muted">
              The fast path skipped QC by design. Run a measured QC check before approving:
            </p>
            <button className="secondary" disabled={busy} onClick={() => runQc(latestFinal.id)}>
              Run QC check on latest final
            </button>
          </div>
        )}

        {qcReport && (
          <div className="qc-panel">
            <h3>Latest QC measurement</h3>
            <p>
              <span className={`badge badge-${qcReport.status === 'PASS' ? 'succeeded' : 'failed'}`}>
                {String(qcReport.status)}
              </span>{' '}
              overall score: {String(qcReport.overall_score ?? '—')} · editing{' '}
              {String(qcReport.editing_score ?? '—')} · visual {String(qcReport.visual_score ?? '—')} ·
              audio {String(qcReport.audio_score ?? '—')}
            </p>
            {Array.isArray(qcReport.issues) && qcReport.issues.length > 0 && (
              <ul className="qc-issues">
                {(qcReport.issues as any[]).map((iss, i) => (
                  <li key={i}>
                    <b>[{String(iss.severity ?? 'info')}]</b> {String(iss.category ?? '')}:{' '}
                    {String(iss.issue ?? iss.message ?? '')}
                    {iss.route_to ? <i> → {String(iss.route_to)}</i> : null}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </section>

      {approvals.length > 0 && (
        <section className="card">
          <h2>Approval record</h2>
          <table>
            <thead>
              <tr>
                <th>When</th>
                <th>Decision</th>
                <th>File</th>
                <th>Notes</th>
              </tr>
            </thead>
            <tbody>
              {approvals.map((ap) => (
                <tr key={ap.id}>
                  <td className="small">{new Date(ap.created_at).toLocaleString()}</td>
                  <td>
                    <span className={`badge badge-${ap.decision}`}>{ap.decision}</span>
                    {ap.file_status !== 'intact' && (
                      <span className="badge badge-cancelled"> file {ap.file_status}</span>
                    )}
                  </td>
                  <td className="mono small">{ap.artifact_path}</td>
                  <td className="small">{ap.notes}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}

      <section className="card">
        <h2>Assistant</h2>
        {id && (
          <ChatPanel
            projectId={id}
            onJobCreated={() => {
              loadAll()
            }}
          />
        )}
      </section>

      <PublishPanel projectId={id ?? ''} latestFinalId={latestFinal?.id ?? null} />
    </div>
  )
}
