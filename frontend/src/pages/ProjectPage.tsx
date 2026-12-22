import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { api } from '../api'
import type { Approval, Artifact, Job, MediaAsset, Project } from '../api'
import AgentBox from '../components/AgentBox'
import PublishPanel from './PublishPanel'

const STAGE_LABELS: Record<string, string> = {
  probe: 'Probe media',
  fast_run: 'Cut, grade & mix (run_fast)',
  validate: 'Validate output',
  qc_measure: 'QC measurement',
  validate_qc: 'Validate QC report',
}

const PLATFORM_LABELS: Record<string, string> = {
  instagram_reels: 'Instagram Reels',
  youtube_shorts: 'YouTube Shorts',
  tiktok: 'TikTok',
  youtube: 'YouTube',
}

function platformLabel(platform: string): string {
  return PLATFORM_LABELS[platform] ?? platform
}

function fmtBytes(n: number | null | undefined): string {
  if (n == null) return '—'
  if (n > 1e9) return `${(n / 1e9).toFixed(2)} GB`
  if (n > 1e6) return `${(n / 1e6).toFixed(1)} MB`
  if (n > 1e3) return `${(n / 1e3).toFixed(0)} KB`
  return `${n} B`
}

function fmtDate(iso: string | undefined | null): string {
  if (!iso) return '—'
  try {
    return new Date(iso).toLocaleString(undefined, {
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    })
  } catch {
    return iso
  }
}

function versionOf(path: string): string {
  const m = path.match(/\/(v\d+)\//i)
  return m ? m[1] : ''
}

type StepState = 'done' | 'active' | 'failed' | 'pending'
interface PipeStep {
  title: string
  state: StepState
  note: string
}

function stageStep(job: Job | undefined, stage: string, title: string): PipeStep {
  if (!job) return { title, state: 'pending', note: 'Not started' }
  const st = job.stages.find((s) => s.name === stage)
  if (!st) {
    if (job.status === 'failed') return { title, state: 'pending', note: 'Not reached' }
    return { title, state: 'pending', note: job.status === 'queued' ? 'Queued' : 'Pending' }
  }
  if (st.status === 'succeeded') return { title, state: 'done', note: 'Completed' }
  if (st.status === 'running') return { title, state: 'active', note: 'Running…' }
  if (st.status === 'failed')
    return { title, state: 'failed', note: (st.error_details ?? 'Failed').split('\n')[0].slice(0, 140) }
  if (st.status === 'cancelled') return { title, state: 'pending', note: 'Cancelled' }
  return { title, state: 'pending', note: 'Pending' }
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
  const [frame, setFrame] = useState<'16:9' | '9:16'>('9:16')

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

  function openLog(jobId: string) {
    setFollowJobId(jobId)
    logOffsetRef.current = 0
    setLogText('')
  }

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

  if (!project) {
    return error ? (
      <div>
        <p>
          <Link to="/" className="ws-back">
            ← Projects
          </Link>
        </p>
        <p className="error">{error}</p>
      </div>
    ) : (
      <p className="muted">Loading project…</p>
    )
  }

  const sortedArtifacts = [...artifacts].sort((a, b) => b.created_at.localeCompare(a.created_at))
  const latestFinal = sortedArtifacts.find((a) => a.type === 'final_video')
  const approvalFor = (artifactId: string) => approvals.find((ap) => ap.artifact_id === artifactId)
  const latestApproval = latestFinal ? approvalFor(latestFinal.id) : undefined
  const busy = activeJob !== null

  const sortedJobs = [...jobs].sort((a, b) => b.created_at.localeCompare(a.created_at))
  const latestFastJob = sortedJobs.find((j) => j.job_type === 'fast_reel')
  const latestQcJob = sortedJobs.find((j) => j.job_type === 'qc_check')

  const totalFootageBytes = assets.reduce((sum, a) => sum + (a.size_bytes || 0), 0)

  const productionState: { label: string; tone: 'green' | 'amber' | 'red' | 'purple' | 'gray' } = latestFinal
    ? latestApproval?.decision === 'approved'
      ? { label: 'Approved', tone: 'green' }
      : latestApproval?.decision === 'rejected'
        ? { label: 'Changes requested', tone: 'red' }
        : { label: 'In review', tone: 'amber' }
    : project.status === 'ready'
      ? { label: 'Draft', tone: 'purple' }
      : project.status === 'error'
        ? { label: 'Error', tone: 'red' }
        : { label: project.status, tone: 'gray' }

  const reviewStep: PipeStep = !latestFinal
    ? { title: 'Review & approve', state: 'pending', note: 'No preview yet' }
    : latestApproval?.decision === 'approved'
      ? { title: 'Review & approve', state: 'done', note: 'Approved' }
      : latestApproval?.decision === 'rejected'
        ? { title: 'Review & approve', state: 'failed', note: 'Changes requested' }
        : { title: 'Review & approve', state: 'pending', note: 'Waiting for your review' }

  const qcStep: PipeStep =
    latestQcJob && (latestQcJob.status === 'running' || latestQcJob.status === 'queued')
      ? { title: 'Quality check', state: 'active', note: 'Measuring…' }
      : latestQcJob && latestQcJob.status === 'failed'
        ? { title: 'Quality check', state: 'failed', note: (latestQcJob.error ?? 'QC failed').slice(0, 140) }
        : qcReport
          ? {
              title: 'Quality check',
              state: 'done',
              note: `${String(qcReport.status ?? 'measured')}${
                qcReport.overall_score != null ? ` · score ${String(qcReport.overall_score)}/100` : ''
              }`,
            }
          : { title: 'Quality check', state: 'pending', note: 'Not run yet' }

  const pipeline: PipeStep[] = [
    stageStep(latestFastJob, 'probe', 'Analyze footage'),
    stageStep(latestFastJob, 'fast_run', 'Cut, grade & mix'),
    stageStep(latestFastJob, 'validate', 'Validate output'),
    qcStep,
    reviewStep,
  ]

  const stepGlyph: Record<StepState, string> = { done: '✓', active: '●', failed: '✕', pending: '○' }

  return (
    <div className="workspace-page">
      <div className="ws-hero">
        <div className="ws-hero-main">
          <div className="ws-title-row">
            <h1 className="ws-title">{project.name}</h1>
            <span className="chip chip-purple">{platformLabel(project.platform)}</span>
            <span
              className={`chip ${
                productionState.tone === 'green'
                  ? 'chip-green'
                  : productionState.tone === 'amber'
                    ? 'chip-amber'
                    : productionState.tone === 'red'
                      ? 'chip-red'
                      : productionState.tone === 'purple'
                        ? 'chip-purple'
                        : ''
              }`}
            >
              {productionState.label}
            </span>
            {project.suite?.stage && <span className="chip">{project.suite.stage}</span>}
          </div>
          <p className="ws-hero-sub">
            {assets.length} clip{assets.length === 1 ? '' : 's'} · {platformLabel(project.platform)} · target runtime{' '}
            {project.duration_s}s
          </p>
        </div>
        <div className="ws-actions">
          {latestFinal && !latestApproval && (
            <>
              <button className="btn-danger-outline" onClick={() => decide(latestFinal.id, 'rejected')}>
                Request changes
              </button>
              <button className="btn-success" onClick={() => decide(latestFinal.id, 'approved')}>
                Approve
              </button>
            </>
          )}
        </div>
      </div>

      {error && <p className="error">{error}</p>}
      {notice && <p className="notice">{notice}</p>}

      <div className="workspace-grid">
        {/* ------------------------------------------------------------ LEFT */}
        <div className="ws-col">
          <section className="panel">
            <div className="panel-head">
              <span className="panel-title">Production details</span>
            </div>
            <p className="muted small details-sub">Project context and current output state</p>
            <div className="details-list">
              <div className="details-item">
                <span className="details-label">Status</span>
                <span className="details-value">{productionState.label}</span>
              </div>
              <div className="details-item">
                <span className="details-label">Pipeline</span>
                <span className="details-value">
                  Fast reel (run_fast){project.suite?.stage ? ` · ${project.suite.stage}` : ''}
                </span>
              </div>
              <div className="details-item">
                <span className="details-label">Source footage</span>
                <span className="details-value">
                  {assets.length} clip{assets.length === 1 ? '' : 's'}
                  {assets.length > 0 ? ` / ${fmtBytes(totalFootageBytes)}` : ''}
                </span>
              </div>
              <div className="details-item">
                <span className="details-label">Runtime target</span>
                <span className="details-value">{project.duration_s}s</span>
              </div>
              <div className="details-item">
                <span className="details-label">Outputs</span>
                <span className="details-value">{platformLabel(project.platform)} · 9:16 vertical</span>
              </div>
              <div className="details-item">
                <span className="details-label">Latest output</span>
                <span className="details-value">
                  {latestFinal
                    ? `${versionOf(latestFinal.path) || 'final'} · ${latestFinal.validation}`
                    : 'none yet'}
                </span>
              </div>
              <div className="details-item">
                <span className="details-label">Last updated</span>
                <span className="details-value">{fmtDate(project.updated_at)}</span>
              </div>
              <div className="details-item">
                <span className="details-label">Folder</span>
                <span className="details-value mono small details-path" title={project.root_path}>
                  {project.root_path}
                </span>
              </div>
            </div>
          </section>

          <section className="panel">
            <div className="panel-head">
              <span className="panel-title">Footage library ({assets.length})</span>
            </div>
            <form className="row footage-import" onSubmit={importMedia}>
              <input
                placeholder="E:\footage\ride01.mp4"
                aria-label="Import footage by path"
                value={mediaPath}
                onChange={(e) => setMediaPath(e.target.value)}
              />
              <button className="secondary" disabled={importing || busy}>
                {importing ? 'Importing…' : 'Import by path'}
              </button>
            </form>
            <div className="row footage-pick-row">
              <label className="file-pick">
                <input
                  type="file"
                  aria-label="Upload footage file"
                  accept="video/mp4,video/quicktime,video/x-matroska,video/webm,.mp4,.mov,.m4v,.mkv,.webm"
                  onChange={onFootagePicked}
                  disabled={uploadingFootage || busy}
                />
              </label>
              <span className="muted small">
                {uploadingFootage
                  ? 'uploading clip — large files can take a while…'
                  : 'uploads copy into INPUT/; originals untouched'}
              </span>
            </div>
            {assets.length === 0 ? (
              <p className="muted small">No footage imported yet. Add a clip to enable production jobs.</p>
            ) : (
              <div className="clip-grid">
                {assets.map((a) => (
                  <div key={a.id} className="clip-tile" title={a.managed_path}>
                    <div className="clip-thumb" aria-hidden="true">
                      <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.5">
                        <rect x="3" y="5" width="18" height="14" rx="2" />
                        <path d="M3 9h18M8 5l-2 4M13 5l-2 4M18 5l-2 4" />
                      </svg>
                      <span className="clip-dur">
                        {a.probe ? `${Number(a.probe.duration).toFixed(0)}s` : '—'}
                      </span>
                    </div>
                    <div className="clip-name">{a.filename}</div>
                    <div className="clip-meta">
                      {a.probe ? `${a.probe.width}×${a.probe.height}` : 'no probe'} · {fmtBytes(a.size_bytes)}
                    </div>
                    {a.has_audio === false && <span className="badge badge-failed">no audio</span>}
                  </div>
                ))}
              </div>
            )}
          </section>
        </div>

        {/* ---------------------------------------------------------- CENTER */}
        <div className="ws-col">
          <section className="panel">
            <div className="panel-head">
              <span className="panel-title">Cinematic preview</span>
              <span
                className="seg"
                role="group"
                aria-label="Preview frame"
                title="Preview frame only — the rendered file keeps its own aspect"
              >
                <button
                  type="button"
                  className={`seg-btn ${frame === '16:9' ? 'active' : ''}`}
                  onClick={() => setFrame('16:9')}
                >
                  16:9
                </button>
                <button
                  type="button"
                  className={`seg-btn ${frame === '9:16' ? 'active' : ''}`}
                  onClick={() => setFrame('9:16')}
                >
                  9:16
                </button>
              </span>
            </div>
            {latestFinal ? (
              <>
                <div className={`preview-frame ${frame === '16:9' ? 'frame-16x9' : 'frame-9x16'}`}>
                  <video
                    key={latestFinal.id}
                    controls
                    preload="metadata"
                    aria-label={`Preview of latest final render ${versionOf(latestFinal.path)}`}
                    src={`/api/artifacts/${latestFinal.id}/preview`}
                  />
                </div>
                <div className="preview-controls-bar">
                  <span className="preview-meta">
                    latest final {versionOf(latestFinal.path) || ''} · {fmtBytes(latestFinal.size_bytes)} ·{' '}
                    {fmtDate(latestFinal.created_at)} · validated {latestFinal.validation}
                  </span>
                  <button className="secondary" disabled={busy} onClick={() => runQc(latestFinal.id)}>
                    Run QC check
                  </button>
                </div>
              </>
            ) : (
              <div className="preview-empty">
                <p>No preview yet.</p>
                <p className="muted small">Run a production job below to render the first cut; it appears here.</p>
              </div>
            )}
          </section>

          <section className="panel">
            <div className="panel-head">
              <span className="panel-title">Timeline / edit decision preview</span>
              <span className="muted small">
                {assets.length} source clip{assets.length === 1 ? '' : 's'}
              </span>
            </div>
            {assets.length === 0 ? (
              <p className="muted small" style={{ margin: 0 }}>
                No clips yet — add footage to see the clip strip.
              </p>
            ) : (
              <div className="clip-strip">
                {assets.map((a) => (
                  <div key={a.id} className="clip-strip-tile" title={a.managed_path}>
                    <div className="clip-thumb" aria-hidden="true">
                      <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.5">
                        <rect x="3" y="5" width="18" height="14" rx="2" />
                        <path d="M3 9h18M8 5l-2 4M13 5l-2 4M18 5l-2 4" />
                      </svg>
                      <span className="clip-dur">{a.probe ? `${Number(a.probe.duration).toFixed(0)}s` : '—'}</span>
                    </div>
                    <div className="clip-strip-name">{a.filename}</div>
                  </div>
                ))}
              </div>
            )}
            <p className="muted small" style={{ margin: '10px 0 0' }}>
              Timeline editing is not available in this build — the pipeline cuts deterministically (run_fast). The
              strip shows your real source clips in import order.
            </p>
          </section>

          <div className="ws-two">
            <section className="panel">
              <div className="panel-head">
                <span className="panel-title">Production pipeline</span>
              </div>
              <div className="pipeline-steps">
                {pipeline.map((s) => (
                  <div key={s.title} className={`pipe-step pipe-${s.state}`}>
                    <span className="pipe-icon" aria-hidden="true">
                      {stepGlyph[s.state]}
                    </span>
                    <div>
                      <div className="pipe-title">{s.title}</div>
                      <div className="pipe-note">{s.note}</div>
                    </div>
                  </div>
                ))}
              </div>
            </section>

            <section className="panel">
              <div className="panel-head">
                <span className="panel-title">Quality check (QC)</span>
                {qcReport && (
                  <span
                    className={`badge badge-${qcReport.status === 'PASS' ? 'succeeded' : 'failed'}`}
                  >
                    {String(qcReport.status)}
                  </span>
                )}
              </div>
              {qcReport ? (
                <>
                  <div className="qc-score-line">
                    <span className="qc-score-big">{String(qcReport.overall_score ?? '—')}</span>
                    <span className="muted small"> / 100</span>
                  </div>
                  <div className="qc-subs muted small">
                    editing {String(qcReport.editing_score ?? '—')} · visual{' '}
                    {String(qcReport.visual_score ?? '—')} · audio {String(qcReport.audio_score ?? '—')}
                  </div>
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
                </>
              ) : (
                <p className="muted small">
                  No measured QC report yet. Run a QC check on the latest final from the preview panel.
                </p>
              )}
            </section>
          </div>

          <section className="panel">
            <div className="panel-head">
              <span className="panel-title">New production job</span>
            </div>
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
                    <input
                      type="file"
                      accept="audio/*,.mp3,.wav,.m4a,.aac,.flac,.ogg"
                      onChange={onMusicPicked}
                      disabled={uploadingMusic}
                    />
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
              <button className="btn-primary" disabled={launching || busy || assets.length === 0}>
                {launching ? 'Launching…' : 'Run fast reel'}
              </button>
            </form>
            {assets.length === 0 && (
              <p className="muted small">Import footage first — the job input is INPUT/.</p>
            )}
          </section>

          <section className="panel">
            <div className="panel-head">
              <span className="panel-title">Job history</span>
            </div>
            {jobs.length === 0 ? (
              <p className="muted small">No jobs yet.</p>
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
                  {sortedJobs.map((j) => (
                    <tr key={j.id} className={activeJob?.id === j.id ? 'row-active' : ''}>
                      <td className="small">{new Date(j.started_at ?? j.created_at).toLocaleTimeString()}</td>
                      <td>{j.job_type}</td>
                      <td>
                        <span className={`badge badge-${j.status}`}>{j.status}</span>
                        {j.status === 'failed' && <div className="stage-error">{j.error?.slice(0, 300)}</div>}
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
                        <button className="secondary" onClick={() => openLog(j.id)}>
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
                  {activeJob && activeJob.cancel_requested && <span className="muted">cancelling…</span>}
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

          <section className="panel">
            <div className="panel-head">
              <span className="panel-title">Artifacts &amp; review</span>
            </div>
            {artifacts.length === 0 ? (
              <p className="muted small">No artifacts yet.</p>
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
                  {sortedArtifacts.map((a) => {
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
              review notes (attached to the next Approve / Reject / Request changes)
              <input
                placeholder="e.g. look matches the reference, pacing holds"
                value={approveNotes}
                onChange={(e) => setApproveNotes(e.target.value)}
              />
            </label>
          </section>

          {approvals.length > 0 && (
            <section className="panel">
              <div className="panel-head">
                <span className="panel-title">Approval record</span>
              </div>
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
        </div>

        {/* ----------------------------------------------------- RIGHT (D) */}
        <div className="ws-col agent-col">
          <AgentBox
            projectId={id ?? ''}
            activeJob={activeJob}
            latestJob={sortedJobs[0] ?? null}
            latestFinal={latestFinal ?? null}
            latestApproval={latestApproval}
            onJobCreated={() => loadAll()}
            onShowLog={openLog}
          />
        </div>
      </div>

      <PublishPanel projectId={id ?? ''} latestFinalId={latestFinal?.id ?? null} />
    </div>
  )
}
