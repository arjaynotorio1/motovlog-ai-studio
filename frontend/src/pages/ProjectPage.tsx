import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { api } from '../api'
import type { Artifact, Job, MediaAsset, Project } from '../api'

const STAGE_LABELS: Record<string, string> = {
  probe: 'Probe media',
  fast_run: 'Cut, grade & mix (run_fast)',
  validate: 'Validate output',
}

function fmtBytes(n: number): string {
  if (n > 1e9) return `${(n / 1e9).toFixed(2)} GB`
  if (n > 1e6) return `${(n / 1e6).toFixed(1)} MB`
  if (n > 1e3) return `${(n / 1e3).toFixed(0)} KB`
  return `${n} B`
}

export default function ProjectPage() {
  const { id } = useParams<{ id: string }>()
  const [project, setProject] = useState<Project | null>(null)
  const [assets, setAssets] = useState<MediaAsset[]>([])
  const [job, setJob] = useState<Job | null>(null)
  const [artifacts, setArtifacts] = useState<Artifact[]>([])
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const [mediaPath, setMediaPath] = useState('')
  const [importing, setImporting] = useState(false)

  const [duration, setDuration] = useState(45)
  const [pace, setPace] = useState('medium')
  const [musicMode, setMusicMode] = useState('none')
  const [musicPath, setMusicPath] = useState('')
  const [launching, setLaunching] = useState(false)

  const [logText, setLogText] = useState('')
  const logOffsetRef = useRef(0)
  const logBoxRef = useRef<HTMLPreElement>(null)

  const loadAll = useCallback(async () => {
    if (!id) return
    try {
      const p = await api.getProject(id)
      setProject(p)
      const m = await api.listMedia(id)
      setAssets(m.assets)
      const a = await api.listArtifacts(id)
      setArtifacts(a.artifacts)
    } catch (e: any) {
      setError(e.message)
    }
  }, [id])

  useEffect(() => {
    loadAll()
  }, [loadAll])

  const activeJobId = job && (job.status === 'queued' || job.status === 'running') ? job.id : null

  useEffect(() => {
    if (!id) return
    const t = setInterval(async () => {
      const j = activeJobId ? await api.getJob(activeJobId).catch(() => null) : null
      if (j) {
        setJob(j)
        if (j.status !== 'queued' && j.status !== 'running') {
          loadAll()
        }
      }
    }, 1500)
    return () => clearInterval(t)
  }, [id, activeJobId, loadAll])

  useEffect(() => {
    if (!job) return
    let stopped = false
    const t = setInterval(async () => {
      if (stopped) return
      const { text } = await api.jobLog(job.id, logOffsetRef.current)
      if (text) {
        logOffsetRef.current += new TextEncoder().encode(text).length
        setLogText((prev) => (prev + text).slice(-200000))
        requestAnimationFrame(() => {
          if (logBoxRef.current) logBoxRef.current.scrollTop = logBoxRef.current.scrollHeight
        })
      }
    }, 1500)
    return () => {
      stopped = true
      clearInterval(t)
    }
  }, [job?.id])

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

  async function launchJob(e: React.FormEvent) {
    e.preventDefault()
    if (!id) return
    setLaunching(true)
    setError('')
    setNotice('')
    logOffsetRef.current = 0
    setLogText('')
    try {
      const options: Record<string, unknown> = { duration_s: duration, pace, music_mode: musicMode }
      if (musicMode !== 'none') options.music_path = musicPath.trim()
      const j = await api.createJob(id, options)
      setJob(j)
    } catch (e: any) {
      setError(e.message)
    } finally {
      setLaunching(false)
    }
  }

  async function cancel() {
    if (!job) return
    try {
      await api.cancelJob(job.id)
    } catch (e: any) {
      setError(e.message)
    }
  }

  if (!project) return <p className="muted">Loading…</p>

  const finalVideo = artifacts.find((a) => a.type === 'final_video' && a.validation === 'passed')
  const busy = job?.status === 'queued' || job?.status === 'running'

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
        <p className="muted">
          Give a local path to a clip; it is copied into <code>INPUT/</code> (original untouched). Raw{' '}
          <code>.insv</code> must be reframed in Insta360 Studio first.
        </p>
        <form className="row" onSubmit={importMedia}>
          <input
            placeholder="E:\footage\ride01.mp4"
            value={mediaPath}
            onChange={(e) => setMediaPath(e.target.value)}
          />
          <button disabled={importing || busy}>{importing ? 'Importing…' : 'Import clip'}</button>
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
        <h2>Production job</h2>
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
            <label>
              track path
              <input
                placeholder="E:\music\track.mp3"
                value={musicPath}
                onChange={(e) => setMusicPath(e.target.value)}
              />
            </label>
          )}
          <button disabled={launching || busy || assets.length === 0}>
            {launching ? 'Launching…' : 'Run fast reel'}
          </button>
        </form>

        {job && (
          <div className="job-panel">
            <div className="row">
              <span className={`badge badge-${job.status}`}>{job.status}</span>
              {busy && job.cancel_requested && <span className="muted">cancelling…</span>}
              {busy && !job.cancel_requested && (
                <button className="secondary" onClick={cancel}>
                  Cancel
                </button>
              )}
              <span className="muted mono">{job.id.slice(0, 8)}</span>
            </div>
            <div className="stages">
              {(job.stages.length
                ? job.stages
                : ['probe', 'fast_run', 'validate'].map((n) => ({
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
            {job.error && <p className="error">{job.error}</p>}
            <pre ref={logBoxRef} className="log">
              {logText || 'log appears here while the job runs…'}
            </pre>
          </div>
        )}
      </section>

      <section className="card">
        <h2>Artifacts</h2>
        {artifacts.length === 0 ? (
          <p className="muted">No artifacts yet.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Type</th>
                <th>Path</th>
                <th>Validation</th>
                <th>Created</th>
              </tr>
            </thead>
            <tbody>
              {artifacts.map((a) => (
                <tr key={a.id}>
                  <td>{a.type}</td>
                  <td className="mono small">{a.path}</td>
                  <td>
                    <span className={`badge badge-${a.validation}`}>{a.validation}</span>
                  </td>
                  <td>{new Date(a.created_at).toLocaleTimeString()}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {finalVideo && (
          <div>
            <h3>Preview</h3>
            <video controls src={`/api/artifacts/${finalVideo.id}/preview`} className="preview" />
            <p className="muted">This fast path skipped QC — review before posting.</p>
          </div>
        )}
      </section>
    </div>
  )
}
