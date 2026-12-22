import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { api } from '../api'
import type { Approval, Artifact, Job, MediaAsset, Project } from '../api'
import ConfirmDialog from '../components/ConfirmDialog'
import DirectorChat from '../components/DirectorChat'
import TimelinePreview from '../components/TimelinePreview'

const STAGE_LABELS: Record<string, string> = {
  probe: 'Probe media',
  fast_run: 'Cut, grade & mix',
  validate: 'Validate output',
  qc_measure: 'QC measurement',
  validate_qc: 'Validate QC report',
}

const JOB_TYPE_LABELS: Record<string, string> = {
  fast_reel: 'Fast reel render',
  qc_check: 'Quality check',
}

const TABS = [
  { id: 'media', label: 'Media' },
  { id: 'audio', label: 'Audio' },
  { id: 'titles', label: 'Titles' },
  { id: 'transitions', label: 'Transitions' },
  { id: 'effects', label: 'Effects' },
] as const

type TabId = (typeof TABS)[number]['id']
type Frame = '16:9' | '9:16'

const ASPECT_KEY = 'studio.editor.aspect'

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
      month: 'short',
      day: '2-digit',
      year: 'numeric',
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

export default function ProjectPage() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const [project, setProject] = useState<Project | null>(null)
  const [assets, setAssets] = useState<MediaAsset[]>([])
  const [jobs, setJobs] = useState<Job[]>([])
  const [artifacts, setArtifacts] = useState<Artifact[]>([])
  const [approvals, setApprovals] = useState<Approval[]>([])
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const [tab, setTab] = useState<TabId>('media')
  const [frame, setFrame] = useState<Frame>(() => {
    try {
      const saved = window.localStorage.getItem(ASPECT_KEY)
      return saved === '16:9' || saved === '9:16' ? saved : '9:16'
    } catch {
      return '9:16'
    }
  })

  const [mediaPath, setMediaPath] = useState('')
  const [importing, setImporting] = useState(false)
  const [uploadingFootage, setUploadingFootage] = useState(false)
  const [clipSearch, setClipSearch] = useState('')
  const [selectedClipId, setSelectedClipId] = useState<string | null>(null)
  const [deleteOpen, setDeleteOpen] = useState(false)
  const [deleteFiles, setDeleteFiles] = useState(true)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState('')
  const [clipToDelete, setClipToDelete] = useState<MediaAsset | null>(null)
  const [clipDeleting, setClipDeleting] = useState(false)
  const [clipDeleteError, setClipDeleteError] = useState('')

  const [duration, setDuration] = useState(45)
  const [pace, setPace] = useState('medium')
  const [musicMode, setMusicMode] = useState('none')
  const [musicPath, setMusicPath] = useState('')
  const [musicFileName, setMusicFileName] = useState('')
  const [uploadingMusic, setUploadingMusic] = useState(false)
  const [launching, setLaunching] = useState(false)

  const detailsRef = useRef<HTMLDetailsElement>(null)
  const [previewReleased, setPreviewReleased] = useState(false)
  const [logText, setLogText] = useState('')
  const logJobRef = useRef<string | null>(null)
  const logOffsetRef = useRef(0)
  const logBoxRef = useRef<HTMLPreElement>(null)
  const [followJobId, setFollowJobId] = useState<string | null>(null)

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

  useEffect(() => {
    try {
      window.localStorage.setItem(ASPECT_KEY, frame)
    } catch {
      /* storage unavailable */
    }
  }, [frame])

  const activeJob = jobs.find((j) => j.status === 'queued' || j.status === 'running') ?? null

  useEffect(() => {
    if (!activeJob) return
    setFollowJobId(activeJob.id)
    const t = setInterval(async () => {
      const j = await api.getJob(activeJob.id).catch(() => null)
      if (j) {
        setJobs((prev) => prev.map((x) => (x.id === j.id ? j : x)))
        if (j.status !== 'queued' && j.status !== 'running') {
          setPreviewReleased(false)
          loadAll()
        }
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

  function openLog(jobId: string) {
    if (detailsRef.current) detailsRef.current.open = true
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

  async function launchJob() {
    if (!id) return
    setLaunching(true)
    setError('')
    setNotice('')
    setPreviewReleased(true)
    try {
      await new Promise((resolve) => setTimeout(resolve, 700))
      const options: Record<string, unknown> = { duration_s: duration, pace, music_mode: musicMode }
      if (musicMode !== 'none') options.music_path = musicPath.trim()
      const j = await api.createJob(id, { job_type: 'fast_reel', options })
      setFollowJobId(j.id)
      await loadAll()
    } catch (e: any) {
      setPreviewReleased(false)
      setError(e.message)
    } finally {
      setLaunching(false)
    }
  }

  async function retry(jobId: string) {
    setError('')
    setPreviewReleased(true)
    try {
      await new Promise((resolve) => setTimeout(resolve, 700))
      const j = await api.retryJob(jobId)
      setFollowJobId(j.id)
      await loadAll()
    } catch (e: any) {
      setPreviewReleased(false)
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

  async function confirmDeleteProject() {
    if (!project) return
    setDeleting(true)
    setDeleteError('')
    try {
      await api.deleteProject(project.id, deleteFiles)
      setDeleteOpen(false)
      navigate('/')
    } catch (e: any) {
      setDeleteError(e.message)
    } finally {
      setDeleting(false)
    }
  }

  async function confirmDeleteClip() {
    if (!project || !clipToDelete) return
    setClipDeleting(true)
    setClipDeleteError('')
    try {
      await api.deleteMedia(project.id, clipToDelete.id)
      if (selectedClipId === clipToDelete.id) setSelectedClipId(null)
      setClipToDelete(null)
      setNotice(`Removed ${clipToDelete.filename} from INPUT/`)
      await loadAll()
    } catch (e: any) {
      setClipDeleteError(e.message)
    } finally {
      setClipDeleting(false)
    }
  }

  if (!project) {
    return error ? (
      <div className="page editor-fallback">
        <p>
          <Link to="/" className="ws-back">
            ← Projects
          </Link>
        </p>
        <p className="error">{error}</p>
      </div>
    ) : (
      <div className="page editor-fallback">
        <p className="muted">Loading project…</p>
      </div>
    )
  }

  const sortedArtifacts = [...artifacts].sort((a, b) => b.created_at.localeCompare(a.created_at))
  const latestFinal = sortedArtifacts.find((a) => a.type === 'final_video')
  const approvalFor = (artifactId: string) => approvals.find((ap) => ap.artifact_id === artifactId)
  const latestApproval = latestFinal ? approvalFor(latestFinal.id) : undefined
  const busy = activeJob !== null
  const sortedJobs = [...jobs].sort((a, b) => b.created_at.localeCompare(a.created_at))

  const productionState: { label: string; chip: string } = latestFinal
    ? latestApproval?.decision === 'approved'
      ? { label: 'Approved', chip: 'chip-green' }
      : latestApproval?.decision === 'rejected'
        ? { label: 'Changes requested', chip: 'chip-red' }
        : { label: 'In review', chip: 'chip-amber' }
    : project.status === 'ready'
      ? { label: 'Draft', chip: 'chip-purple' }
      : { label: project.status, chip: '' }

  const q = clipSearch.trim().toLowerCase()
  const filteredAssets = q ? assets.filter((a) => a.filename.toLowerCase().includes(q)) : assets
  const selectedClip = assets.find((a) => a.id === selectedClipId) ?? null
  const musicName = musicFileName || (musicPath ? musicPath.split(/[\\/]/).pop() : '')

  return (
    <div className="editor">
      <header className="editor-topbar">
        <div className="editor-crumb">
          <Link to="/" className="editor-crumb-link">
            Projects
          </Link>
          <span className="editor-crumb-sep" aria-hidden="true">
            ›
          </span>
          <span className="editor-crumb-name" title={project.name}>
            {project.name}
          </span>
          <span className={`chip ${productionState.chip}`}>{productionState.label}</span>
        </div>
        <div className="editor-topbar-right">
          <span
            className="editor-sync"
            title="Every change is saved to the server immediately — there is nothing to save manually"
          >
            <span className={`dot ${error ? 'dot-bad' : 'dot-ok'}`} />
            {error ? 'Sync issue' : 'Synced'}
          </span>
          <span className="seg" role="group" aria-label="Preview frame">
            <button
              type="button"
              className={`seg-btn ${frame === '16:9' ? 'active' : ''}`}
              onClick={() => setFrame('16:9')}
              title="Preview frame only — the rendered file keeps its own aspect"
            >
              16:9
            </button>
            <button
              type="button"
              className={`seg-btn ${frame === '9:16' ? 'active' : ''}`}
              onClick={() => setFrame('9:16')}
              title="Preview frame only — the rendered file keeps its own aspect"
            >
              9:16
            </button>
          </span>
          <button
            type="button"
            className="editor-del-btn"
            title="Delete project…"
            aria-label="Delete project"
            onClick={() => {
              setDeleteError('')
              setDeleteFiles(true)
              setDeleteOpen(true)
            }}
          >
            <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true">
              <path d="M3.5 5.5h13M8 5.5V4a1 1 0 0 1 1-1h2a1 1 0 0 1 1 1v1.5M5 5.5l.7 10a1.5 1.5 0 0 0 1.5 1.4h5.6a1.5 1.5 0 0 0 1.5-1.4l.7-10" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
          </button>
          <Link to={`/approvals?project=${project.id}`} className="btn-primary editor-export">
            Export
          </Link>
        </div>
      </header>

      {error && <p className="error editor-msg">{error}</p>}
      {notice && <p className="notice editor-msg">{notice}</p>}

      <div className="editor-body">
        {/* LEFT: media and tools */}
        <aside className="editor-left">
          <div className="editor-tabs" role="tablist" aria-label="Media and tools">
            {TABS.map((t) => (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={tab === t.id}
                className={`editor-tab ${tab === t.id ? 'active' : ''}`}
                onClick={() => setTab(t.id)}
              >
                {t.label}
              </button>
            ))}
          </div>

          {tab === 'media' && (
            <div className="editor-tabpanel">
              <div className="editor-import-row">
                <label className="btn-primary btn-sm editor-import-btn">
                  Import media
                  <input
                    type="file"
                    accept="video/mp4,video/quicktime,video/x-matroska,video/webm,.mp4,.mov,.m4v,.mkv,.webm"
                    onChange={onFootagePicked}
                    disabled={uploadingFootage || busy}
                  />
                </label>
                {uploadingFootage ? (
                  <span className="muted small">uploading clip…</span>
                ) : (
                  <span className="muted small">copies into INPUT/ · original untouched</span>
                )}
              </div>
              <form className="editor-pathform" onSubmit={importMedia}>
                <input
                  type="text"
                  placeholder="or import by path: E:\footage\ride01.mp4"
                  aria-label="Import footage by path"
                  value={mediaPath}
                  onChange={(e) => setMediaPath(e.target.value)}
                />
                <button className="secondary btn-sm" disabled={importing || busy || !mediaPath.trim()}>
                  {importing ? '…' : 'Add'}
                </button>
              </form>
              <input
                className="search-input"
                type="search"
                placeholder="Search media…"
                aria-label="Search media"
                value={clipSearch}
                onChange={(e) => setClipSearch(e.target.value)}
              />
              {filteredAssets.length === 0 ? (
                <p className="muted small">
                  {assets.length === 0
                    ? 'No footage yet. Import a clip — it is copied into INPUT/ and the original stays untouched.'
                    : 'No clips match your search.'}
                </p>
              ) : (
                <div className="editor-clip-grid">
                  {filteredAssets.map((a) => (
                    <div key={a.id} className="editor-clip-wrap">
                      <button
                        type="button"
                        className={`editor-clip ${selectedClipId === a.id ? 'selected' : ''}`}
                        onClick={() => setSelectedClipId(a.id)}
                        title={a.managed_path}
                      >
                        <span className="editor-clip-thumb" aria-hidden="true">
                          <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.5">
                            <rect x="3" y="5" width="18" height="14" rx="2" />
                            <path d="M3 9h18M8 5l-2 4M13 5l-2 4M18 5l-2 4" />
                          </svg>
                          <em>{a.probe ? `${Number(a.probe.duration).toFixed(0)}s` : '—'}</em>
                        </span>
                        <span className="editor-clip-name">{a.filename}</span>
                        {a.has_audio === false && <span className="badge badge-failed">no audio</span>}
                      </button>
                      <button
                        type="button"
                        className="editor-clip-remove"
                        aria-label={`Remove clip ${a.filename}`}
                        title={busy ? 'Cancel the active job first' : `Remove ${a.filename} from INPUT/…`}
                        disabled={busy}
                        onClick={() => {
                          setClipDeleteError('')
                          setClipToDelete(a)
                        }}
                      >
                        ×
                      </button>
                    </div>
                  ))}
                </div>
              )}
              {selectedClip && (
                <div className="editor-clip-info">
                  <div className="details-label">Selected clip</div>
                  <div className="small editor-clip-info-name">{selectedClip.filename}</div>
                  <div className="muted small">
                    {selectedClip.probe
                      ? `${selectedClip.probe.width}×${selectedClip.probe.height} · ${Number(selectedClip.probe.duration).toFixed(1)}s`
                      : 'no probe'}{' '}
                    · {fmtBytes(selectedClip.size_bytes)} · audio{' '}
                    {selectedClip.has_audio === false ? 'missing' : 'present'}
                  </div>
                </div>
              )}
            </div>
          )}

          {tab === 'audio' && (
            <div className="editor-tabpanel">
              <p className="muted small">
                Music attached to the next preview render. Uploaded tracks are copied into the project&apos;s
                AUDIO/music folder.
              </p>
              <label className="editor-field">
                music mode
                <select value={musicMode} onChange={(e) => setMusicMode(e.target.value)}>
                  <option value="none">No music (engine sound only)</option>
                  <option value="licensed">Licensed — burn the track into the reel</option>
                  <option value="commercial">Commercial — cut to beat, add in-app later</option>
                </select>
              </label>
              {musicMode !== 'none' && (
                <>
                  <label className="editor-field">
                    music file
                    <input
                      type="file"
                      accept="audio/*,.mp3,.wav,.m4a,.aac,.flac,.ogg"
                      onChange={onMusicPicked}
                      disabled={uploadingMusic}
                    />
                  </label>
                  <label className="editor-field">
                    or track path
                    <input
                      type="text"
                      placeholder="E:\music\track.mp3"
                      value={musicPath}
                      onChange={(e) => {
                        setMusicPath(e.target.value)
                        setMusicFileName('')
                      }}
                    />
                  </label>
                  {uploadingMusic && <span className="muted small">uploading…</span>}
                  {!uploadingMusic && musicFileName && (
                    <span className="notice small">using uploaded: {musicFileName}</span>
                  )}
                </>
              )}
              <p className="muted small">Length and pace are set in the render strip under the preview.</p>
            </div>
          )}

          {(tab === 'titles' || tab === 'transitions' || tab === 'effects') && (
            <div className="editor-tabpanel">
              <div className="editor-unavailable">
                <p>
                  <b>
                    {TABS.find((t) => t.id === tab)?.label} are not available in this build.
                  </b>
                </p>
                <p className="muted small">
                  The deterministic pipeline does not implement {tab}. Supported edit controls are footage (Media
                  tab), music (Audio tab), length and pace (render strip) plus the Director chat.
                </p>
              </div>
            </div>
          )}
        </aside>

        {/* CENTER */}
        <section className="editor-center">
          <div className="editor-preview-wrap">
            {latestFinal && !previewReleased ? (
              <div className={`editor-preview-frame ${frame === '16:9' ? 'frame-16x9' : 'frame-9x16'}`}>
                <video
                  key={latestFinal.id}
                  controls
                  preload="metadata"
                  aria-label={`Preview of latest final render ${versionOf(latestFinal.path)}`}
                  src={`/api/artifacts/${latestFinal.id}/preview`}
                />
              </div>
            ) : (
              <div className="editor-preview-empty">
                {previewReleased ? (
                  <>
                    <p>Rendering preview…</p>
                    <p className="muted small">
                      The preview player is unloaded while the pipeline renders and replaces the final file.
                    </p>
                  </>
                ) : (
                  <>
                    <p>No rendered preview yet.</p>
                    <p className="muted small">
                      Set the render options below and choose “Render preview” — the deterministic pipeline probes,
                      cuts, grades and mixes your footage, then the result appears here.
                    </p>
                  </>
                )}
              </div>
            )}
            <div className="editor-preview-meta">
              {previewReleased
                ? 'Rendering preview…'
                : latestFinal
                  ? `Latest render ${versionOf(latestFinal.path) || ''} · ${fmtBytes(latestFinal.size_bytes)} · ${fmtDate(latestFinal.created_at)} · validated ${latestFinal.validation}`
                  : 'No render yet'}
            </div>
          </div>

          <div className="editor-renderbar" role="group" aria-label="Render options">
            <span className="panel-title">Render preview</span>
            <label>
              length
              <input
                type="number"
                min={5}
                max={90}
                value={duration}
                onChange={(e) => setDuration(Number(e.target.value))}
              />
              s
            </label>
            <label>
              pace
              <select value={pace} onChange={(e) => setPace(e.target.value)}>
                <option value="slow">slow</option>
                <option value="medium">medium</option>
                <option value="fast">fast</option>
              </select>
            </label>
            <span className="renderbar-music muted small">
              music: {musicMode}
              {musicMode !== 'none' && musicName ? ` (${musicName})` : ''}
            </span>
            <button
              type="button"
              className="btn-primary"
              disabled={launching || busy || assets.length === 0}
              onClick={launchJob}
            >
              {launching ? 'Starting…' : 'Render preview'}
            </button>
            {activeJob && (
              <>
                <button type="button" className="secondary" onClick={cancel}>
                  {activeJob.cancel_requested ? 'Cancelling…' : 'Cancel'}
                </button>
                <span className="muted small">
                  {JOB_TYPE_LABELS[activeJob.job_type] ?? activeJob.job_type} · {activeJob.status}
                </span>
                {activeJob.stages.map((s) => (
                  <span key={s.name} className={`stage-inline stage-${s.status}`}>
                    {STAGE_LABELS[s.name] ?? s.name}
                  </span>
                ))}
              </>
            )}
            {assets.length === 0 && <span className="muted small">import footage first</span>}
          </div>

          <TimelinePreview assets={assets} />

          <details className="editor-advanced" ref={detailsRef}>
            <summary>Advanced details — jobs, artifacts, approvals, log</summary>
            <div className="editor-advanced-body">
              <div className="adv-col">
                <div className="panel-title">Job history</div>
                {sortedJobs.length === 0 ? (
                  <p className="muted small">No jobs yet.</p>
                ) : (
                  <table>
                    <thead>
                      <tr>
                        <th>Started</th>
                        <th>Type</th>
                        <th>Status</th>
                        <th></th>
                      </tr>
                    </thead>
                    <tbody>
                      {sortedJobs.map((j) => (
                        <tr key={j.id} className={activeJob?.id === j.id ? 'row-active' : ''}>
                          <td className="small">{new Date(j.started_at ?? j.created_at).toLocaleTimeString()}</td>
                          <td>{JOB_TYPE_LABELS[j.job_type] ?? j.job_type}</td>
                          <td>
                            <span className={`badge badge-${j.status}`}>{j.status}</span>
                            {j.status === 'failed' && <div className="stage-error">{j.error?.slice(0, 240)}</div>}
                          </td>
                          <td>
                            {j.status === 'queued' || j.status === 'running' ? (
                              <button type="button" className="secondary btn-xs" onClick={cancel}>
                                Cancel
                              </button>
                            ) : (
                              <button type="button" className="secondary btn-xs" onClick={() => retry(j.id)}>
                                {j.status === 'succeeded' ? 'Run again' : 'Retry'}
                              </button>
                            )}{' '}
                            <button type="button" className="secondary btn-xs" onClick={() => openLog(j.id)}>
                              Log
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
                {followJobId && (
                  <>
                    <div className="muted mono small" style={{ marginTop: 8 }}>
                      log: {followJobId.slice(0, 8)}
                    </div>
                    <pre ref={logBoxRef} className="log">
                      {logText || 'log appears here while the job runs…'}
                    </pre>
                  </>
                )}
              </div>

              <div className="adv-col">
                <div className="panel-title">Artifacts</div>
                {sortedArtifacts.length === 0 ? (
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
                              {ap ? (
                                <span className={`badge badge-${ap.decision}`}>{ap.decision}</span>
                              ) : (
                                <span className="muted small">—</span>
                              )}
                            </td>
                          </tr>
                        )
                      })}
                    </tbody>
                  </table>
                )}
                {approvals.length > 0 && (
                  <>
                    <div className="panel-title" style={{ marginTop: 14 }}>
                      Approval record
                    </div>
                    <table>
                      <thead>
                        <tr>
                          <th>When</th>
                          <th>Decision</th>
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
                            <td className="small">{ap.notes}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </>
                )}
              </div>
            </div>
          </details>
        </section>

        {/* RIGHT: persistent AI Director chat */}
        <DirectorChat
          projectId={id ?? ''}
          activeJob={activeJob}
          latestJob={sortedJobs[0] ?? null}
          latestFinal={latestFinal ?? null}
          latestApproval={latestApproval}
          onJobCreated={() => loadAll()}
          onShowLog={openLog}
        />
      </div>

      {deleteOpen && (
        <ConfirmDialog
          title={`Delete project “${project.name}”?`}
          message={
            <p className="small">
              The project is removed from the library together with its jobs, artifacts, approvals, chat history and
              publish requests.
            </p>
          }
          confirmLabel="Delete project"
          busy={deleting}
          error={deleteError}
          onConfirm={confirmDeleteProject}
          onCancel={() => {
            if (!deleting) {
              setDeleteOpen(false)
              setDeleteError('')
            }
          }}
        >
          <label className="check modal-check">
            <input
              type="checkbox"
              checked={deleteFiles}
              onChange={(e) => setDeleteFiles(e.target.checked)}
              disabled={deleting}
            />
            <span>
              Also delete the project folder on disk — <span className="mono small">{project.root_path}</span> (INPUT
              copies, renders, music)
            </span>
          </label>
          <p className="muted small modal-note">
            Files outside the project folder (your originals) are never touched. Active jobs block deletion.
          </p>
        </ConfirmDialog>
      )}

      {clipToDelete && (
        <ConfirmDialog
          title={`Remove “${clipToDelete.filename}” from this project?`}
          message={
            <p className="small">
              This deletes the project&apos;s copy in <span className="mono">INPUT/</span> and its probe metadata. The
              original file elsewhere on your disk is untouched.
            </p>
          }
          confirmLabel="Remove clip"
          busy={clipDeleting}
          error={clipDeleteError}
          onConfirm={confirmDeleteClip}
          onCancel={() => {
            if (!clipDeleting) {
              setClipToDelete(null)
              setClipDeleteError('')
            }
          }}
        />
      )}
    </div>
  )
}
