import { useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../api'
import type { AssetAnalysis, MediaAsset, MusicFile } from '../api'
import ConfirmDialog from '../components/ConfirmDialog'
import { fmtBytes } from '../lib/aggregate'
import { Waveform } from './MediaBits'
import type { Effect, MediaClip, PlanDoc, TitleClip, TitleStyle } from './types'
import {
  EFFECT_DEFS,
  MAX_EFFECTS,
  effectValue,
  findClip,
  fmtTime,
  timelineDuration,
} from './types'

export type EditorTab = 'media' | 'audio' | 'titles' | 'transitions' | 'effects'

export const EDITOR_TABS: { id: EditorTab; label: string; icon: string }[] = [
  { id: 'media', label: 'Media', icon: 'media' },
  { id: 'audio', label: 'Audio', icon: 'audio' },
  { id: 'titles', label: 'Titles', icon: 'titles' },
  { id: 'transitions', label: 'Transitions', icon: 'transitions' },
  { id: 'effects', label: 'Effects', icon: 'effects' },
]

interface LeftPanelProps {
  projectId: string
  tab: EditorTab
  onTab: (t: EditorTab) => void
  assets: MediaAsset[]
  uploading: boolean
  onUploadFootage: (file: File) => void | Promise<void>
  onImportPath: (path: string) => Promise<boolean>
  onRelinkAsset: (assetId: string, path: string) => Promise<MediaAsset | null>
  onDeleteAsset: (asset: MediaAsset) => void
  onAddAssetAtPlayhead: (asset: MediaAsset) => void
  musicFiles: MusicFile[]
  uploadingMusic: boolean
  onUploadMusic: (file: File) => void | Promise<void>
  onAddMusicAtPlayhead: (file: string) => void
  musicDur: Record<string, number>
  onMusicDuration: (file: string, dur: number) => void
  onLinkMusic?: (path: string) => Promise<boolean>
  doc: PlanDoc
  selectedClipId: string | null
  onSelectClip: (clipId: string) => void
  onAddTitle: () => void
  onUpdateTitle: (clipId: string, patch: Record<string, unknown>, label: string) => void
  onDeleteSelected: () => void
  onTransition: (clipId: string, edge: 'in' | 'out' | 'between', enabled: boolean, duration: number, alignment?: 'center' | 'start' | 'end') => void
  onAddEffect: (clipId: string, type: string, value: number) => void
  onUpdateEffect: (clipId: string, effectId: string, value: number) => void
  onRemoveEffect: (clipId: string, effectId: string) => void
  onResetEffects?: (clipId: string) => void
  onUpdateMusicClip?: (clipId: string, patch: Record<string, unknown>, label: string) => void
}

function TabIcon({ name }: { name: string }) {
  const p = {
    width: 18, height: 18, viewBox: '0 0 20 20', fill: 'none', stroke: 'currentColor',
    strokeWidth: 1.6, 'aria-hidden': true as const,
  }
  switch (name) {
    case 'media':
      return (
        <svg {...p}><rect x="2.5" y="4" width="15" height="12" rx="2" /><path d="M8.4 7.2l4.4 2.8-4.4 2.8V7.2Z" fill="currentColor" stroke="none" /></svg>
      )
    case 'audio':
      return (
        <svg {...p}><path d="M8 14.5V5l7-1.5v9" /><circle cx="6" cy="14.5" r="2" /><circle cx="13" cy="12.5" r="2" /></svg>
      )
    case 'titles':
      return <svg {...p}><path d="M4 5h12M10 5v11M7.5 16h5" strokeLinecap="round" /></svg>
    case 'transitions':
      return <svg {...p}><path d="M3 4h6v12H3zM17 4h-6v12h6z" /><path d="M9.5 10h1" /></svg>
    default:
      return <svg {...p}><path d="M10 2.5l1.9 4.6 4.6 1.9-4.6 1.9L10 15.5l-1.9-4.6L3.5 9l4.6-1.9L10 2.5ZM15.5 14l.8 2 2 .8-2 .8-.8 2-.8-2-2-.8 2-.8.8-2Z" /></svg>
  }
}

const VIDEO_DROP_EXTS = ['.mp4', '.mov', '.m4v', '.mkv', '.webm']
const AUDIO_DROP_EXTS = ['.mp3', '.wav', '.m4a', '.aac', '.flac', '.ogg']

function fileExt(name: string): string {
  const i = name.lastIndexOf('.')
  return i >= 0 ? name.slice(i).toLowerCase() : ''
}

function fileMatchesKind(file: File, kind: 'media' | 'audio'): boolean {
  const ext = fileExt(file.name)
  if (kind === 'media') {
    return VIDEO_DROP_EXTS.includes(ext) || (!!file.type && file.type.toLowerCase().startsWith('video/'))
  }
  return AUDIO_DROP_EXTS.includes(ext) || (!!file.type && file.type.toLowerCase().startsWith('audio/'))
}

export default function LeftPanel(props: LeftPanelProps) {
  const { tab, onTab } = props
  const canDropFiles = tab === 'media' || tab === 'audio'
  const [dropActive, setDropActive] = useState(false)
  const [dropError, setDropError] = useState('')
  const dragDepth = useRef(0)

  const isFileDrag = (e: React.DragEvent) => {
    const types = e.dataTransfer?.types
    if (!types) return false
    for (let i = 0; i < types.length; i += 1) {
      if (types[i] === 'Files') return true
    }
    return false
  }

  const clearDrop = () => {
    dragDepth.current = 0
    setDropActive(false)
  }

  const onDragEnter = (e: React.DragEvent<HTMLDivElement>) => {
    if (!canDropFiles || !isFileDrag(e)) return
    e.preventDefault()
    dragDepth.current += 1
    setDropActive(true)
    setDropError('')
  }

  const onDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    if (!canDropFiles || !isFileDrag(e)) return
    e.preventDefault()
    e.stopPropagation()
    e.dataTransfer.dropEffect = 'copy'
    if (!dropActive) setDropActive(true)
  }

  const onDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    if (!canDropFiles || !isFileDrag(e)) return
    e.preventDefault()
    dragDepth.current = Math.max(0, dragDepth.current - 1)
    if (dragDepth.current === 0) setDropActive(false)
  }

  const onDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    if (!canDropFiles || !isFileDrag(e)) return
    e.preventDefault()
    e.stopPropagation()
    clearDrop()
    setDropError('')
    const kind = tab === 'audio' ? 'audio' : 'media'
    const files = Array.from(e.dataTransfer?.files || [])
    if (files.length === 0) return
    const accepted = files.filter((f) => fileMatchesKind(f, kind))
    const rejected = files.filter((f) => !fileMatchesKind(f, kind))
    if (accepted.length === 0) {
      setDropError(
        kind === 'media'
          ? 'Drop a video file here (.mp4, .mov, .m4v, .mkv or .webm).'
          : 'Drop an audio file here (.mp3, .wav, .m4a, .aac, .flac or .ogg).',
      )
      return
    }
    if (rejected.length > 0) {
      const names = rejected.slice(0, 2).map((f) => f.name).join(', ')
      setDropError(`Skipped ${rejected.length} unsupported file${rejected.length === 1 ? '' : 's'} (${names}${rejected.length > 2 ? ', …' : ''}).`)
    }
    for (const file of accepted) {
      try {
        if (kind === 'media') await props.onUploadFootage(file)
        else await props.onUploadMusic(file)
      } catch (err: any) {
        setDropError(err?.message || `Could not upload '${file.name}'`)
      }
    }
  }

  return (
    <aside className="nle-left" aria-label="Editing tools">
      <div className="nle-tabs" role="tablist">
        {EDITOR_TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            className={`nle-tab ${tab === t.id ? 'active' : ''}`}
            onClick={() => {
              setDropError('')
              clearDrop()
              onTab(t.id)
            }}
          >
            <TabIcon name={t.icon} />
            <span>{t.label}</span>
          </button>
        ))}
      </div>
      <div
        className={`nle-tab-body${dropActive ? ' drop-active' : ''}`}
        onDragEnter={onDragEnter}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={onDrop}
      >
        {dropError && (
          <div className="nle-drop-error" role="alert">
            {dropError}
            <button type="button" className="nle-drop-error-close" onClick={() => setDropError('')} aria-label="Dismiss drop message">×</button>
          </div>
        )}
        {tab === 'media' && <MediaTab {...props} />}
        {tab === 'audio' && <AudioTab {...props} />}
        {tab === 'titles' && <TitlesTab {...props} />}
        {tab === 'transitions' && <TransitionsTab {...props} />}
        {tab === 'effects' && <EffectsTab {...props} />}
        {dropActive && canDropFiles && (
          <div className="nle-drop-overlay" role="status" aria-live="polite">
            <span className="nle-drop-icon" aria-hidden="true">⤓</span>
            <strong>{tab === 'media' ? 'Drop video to upload' : 'Drop music to upload'}</strong>
            <span>{tab === 'media' ? 'Adds the file to this project and the timeline.' : 'Adds the track to this project’s music list.'}</span>
          </div>
        )}
      </div>
    </aside>
  )
}

function MediaTab(props: LeftPanelProps) {
  const { projectId, assets, uploading, onUploadFootage, onImportPath, onRelinkAsset, onDeleteAsset, onAddAssetAtPlayhead } = props
  const [query, setQuery] = useState('')
  const [showPath, setShowPath] = useState(false)
  const [path, setPath] = useState('')
  const [pathBusy, setPathBusy] = useState(false)
  const [relinkAsset, setRelinkAsset] = useState<MediaAsset | null>(null)
  const [relinkPath, setRelinkPath] = useState('')
  const [relinkBusy, setRelinkBusy] = useState(false)
  const [relinkError, setRelinkError] = useState('')
  const [relinkCheck, setRelinkCheck] = useState<Awaited<ReturnType<typeof api.validateRelink>> | null>(null)
  const [previewAsset, setPreviewAsset] = useState<MediaAsset | null>(null)
  const [analysisOpen, setAnalysisOpen] = useState<string | null>(null)
  const [analysis, setAnalysis] = useState<Record<string, AssetAnalysis | 'loading' | { error: string }>>({})
  const [analysisProgress, setAnalysisProgress] = useState<Record<string, string>>({})
  const [analysisJobs, setAnalysisJobs] = useState<Record<string, string>>({})
  const fileRef = useRef<HTMLInputElement | null>(null)

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return assets
    return assets.filter((a) => a.filename.toLowerCase().includes(q))
  }, [assets, query])

  const fetchAnalysisJob = async (assetId: string, force: boolean): Promise<AssetAnalysis> => {
    setAnalysisProgress((prev) => ({ ...prev, [assetId]: 'queued' }))
    let data = force
      ? await api.refreshAnalysis(projectId, assetId)
      : await api.getAnalysis(projectId, assetId)
    if (!data.analysis_pending && data.status !== 'queued' && data.status !== 'running') {
      return data
    }
    if (!data.job_id) {
      throw new Error(data.reason || 'Analysis is waiting for an active project job to finish.')
    }
    const jobId = data.job_id
    setAnalysisJobs((prev) => ({ ...prev, [assetId]: jobId }))
    for (let i = 0; i < 240; i += 1) {
      const job = await api.getJob(jobId)
      setAnalysisProgress((prev) => ({ ...prev, [assetId]: job.status === 'running' ? 'running' : job.status }))
      if (job.status === 'failed') throw new Error(job.error || `Analysis job ${jobId.slice(0, 8)} failed`)
      if (job.status === 'cancelled') throw new Error(`Analysis job ${jobId.slice(0, 8)} was cancelled`)
      if (job.status === 'succeeded') {
        data = await api.getAnalysis(projectId, assetId)
        if (!data.analysis_pending) {
          setAnalysisJobs((prev) => { const n = { ...prev }; delete n[assetId]; return n })
          return data
        }
      }
      await new Promise((resolve) => window.setTimeout(resolve, 500))
    }
    throw new Error('Analysis is still running in the background; reopen this clip later.')
  }

  const toggleAnalysis = async (assetId: string) => {
    if (analysisOpen === assetId) {
      setAnalysisOpen(null)
      return
    }
    setAnalysisOpen(assetId)
    if (analysis[assetId] && analysis[assetId] !== 'loading' && !('error' in (analysis[assetId] as object))) return
    setAnalysis((prev) => ({ ...prev, [assetId]: 'loading' }))
    try {
      const data = await fetchAnalysisJob(assetId, false)
      setAnalysis((prev) => ({ ...prev, [assetId]: data }))
    } catch (e: any) {
      setAnalysis((prev) => ({ ...prev, [assetId]: { error: e.message || 'analysis failed' } }))
    }
  }

  const refreshAnalysis = async (assetId: string) => {
    setAnalysis((prev) => ({ ...prev, [assetId]: 'loading' }))
    try {
      const data = await fetchAnalysisJob(assetId, true)
      setAnalysis((prev) => ({ ...prev, [assetId]: data }))
    } catch (e: any) {
      setAnalysis((prev) => ({ ...prev, [assetId]: { error: e.message || 'analysis failed' } }))
    }
  }

  const submitPath = async () => {
    const p = path.trim()
    if (!p || pathBusy) return
    setPathBusy(true)
    const ok = await onImportPath(p)
    setPathBusy(false)
    if (ok) {
      setPath('')
      setShowPath(false)
    }
  }

  const openRelink = (asset: MediaAsset) => {
    setRelinkAsset(asset)
    setRelinkPath('')
    setRelinkError('')
    setRelinkCheck(null)
  }

  const submitRelink = async () => {
    if (!relinkAsset || !relinkPath.trim() || relinkBusy) return
    setRelinkBusy(true)
    setRelinkError('')
    try {
      const check = await api.validateRelink(projectId, relinkAsset.id, relinkPath.trim())
      setRelinkCheck(check)
      if (!check.matches) {
        setRelinkError('Replacement does not match the registered clip - refusing to substitute another file.')
        return
      }
      const updated = await onRelinkAsset(relinkAsset.id, relinkPath.trim())
      if (updated) {
        setRelinkAsset(null)
        setRelinkPath('')
      }
    } catch (e: any) {
      setRelinkError(e.message || 'Relink failed')
    } finally {
      setRelinkBusy(false)
    }
  }

  return (
    <div className="nle-panel">
      <div className="nle-panel-actions">
        <button
          type="button"
          className="nle-primary-btn"
          onClick={() => fileRef.current?.click()}
          disabled={uploading}
          title="Upload a video file from this computer (stores a copy inside this project)"
        >
          {uploading ? 'Uploading…' : '↑ Upload Video'}
        </button>
        <input
          ref={fileRef}
          type="file"
          accept="video/*,.mp4,.mov,.m4v,.mkv,.webm"
          style={{ display: 'none' }}
          onChange={(e) => {
            const f = e.target.files?.[0]
            if (f) onUploadFootage(f)
            e.target.value = ''
          }}
        />
        <button
          type="button"
          className="nle-ghost-btn"
          onClick={() => setShowPath((v) => !v)}
          title="Reference an existing video wherever it lives on this computer — no copy is made"
        >
          Link Local File
        </button>
      </div>
      {showPath && (
        <div className="nle-path-box">
          <div className="nle-path-row">
            <input
              placeholder="C:\Videos\ride.mp4 or D:\Footage\clip.mov"
              value={path}
              onChange={(e) => setPath(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') submitPath()
              }}
              aria-label="Path to existing local video"
            />
            <button type="button" className="nle-small-btn" onClick={submitPath} disabled={pathBusy || !path.trim()}>
              {pathBusy ? '…' : 'Link'}
            </button>
          </div>
          <p className="nle-link-hint">Links the original in place — no copy is made and the source file is never changed.</p>
        </div>
      )}
      <p className="nle-drop-hint">…or drag &amp; drop video files anywhere in this panel to upload them.</p>
      <div className="nle-search">
        <svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><circle cx="8.6" cy="8.6" r="5" /><path d="M12.4 12.4 16.5 16.5" strokeLinecap="round" /></svg>
        <input
          placeholder="Search media..."
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-label="Search media"
        />
      </div>
      {filtered.length === 0 ? (
        <p className="nle-hint">
          {assets.length === 0
            ? 'No footage yet. Link a local video (no copy) or upload one, then add it to the timeline.'
            : 'No clips match your search.'}
        </p>
      ) : (
        <div className="nle-media-grid">
          {filtered.map((a) => {
            const dur = Number(a.probe?.duration ?? 0)
            const an = analysis[a.id]
            const open = analysisOpen === a.id
            return (
              <div key={a.id} className={`nle-media-card-wrap${a.missing ? ' missing' : ''}`}>
                <div
                  className={`nle-media-card${a.missing ? ' missing' : ''}`}
                  draggable={!a.missing}
                  onDragStart={(e) => {
                    if (a.missing) {
                      e.preventDefault()
                      return
                    }
                    e.dataTransfer.setData('application/x-asset', a.id)
                    e.dataTransfer.effectAllowed = 'copy'
                  }}
                  title={`${a.filename}${dur ? ` · ${dur.toFixed(1)}s` : ''}${a.linked ? ' · linked original' : ' · project copy'}\n${a.managed_path}${a.missing ? '\nMISSING - relink this media' : '\nDrag to the timeline'}`}
                >
                  <div className={`nle-media-thumb${a.missing ? ' missing' : ''}`}>
                    {a.missing ? (
                      <span className="nle-missing-label">Original missing</span>
                    ) : (
                      <>
                        <img src={`${api.mediaThumbUrl(projectId, a.id, Math.min(1, Math.max(0.2, dur / 3)))}&v=${encodeURIComponent(a.managed_path)}`} alt="" draggable={false} loading="lazy" onClick={() => setPreviewAsset(a)} style={{ cursor: 'pointer' }} title="Preview source" />
                        {dur > 0 && <span className="nle-media-dur">{fmtTime(dur)}</span>}
                        <span className={`nle-src-badge ${a.linked ? 'linked' : 'copy'}`} title={a.linked ? 'Linked original (referenced in place)' : 'Uploaded copy in this project'}>
                          {a.linked ? 'LINKED' : 'UPLOAD'}
                        </span>
                        <button
                          type="button"
                          className="nle-media-add"
                          title="Add to timeline at playhead"
                          aria-label={`Add ${a.filename} at playhead`}
                          onClick={() => onAddAssetAtPlayhead(a)}
                        >
                          +
                        </button>
                      </>
                    )}
                  </div>
                  <div className="nle-media-meta">
                    <span className="nle-media-name" title={a.managed_path}>{a.filename}</span>
                    <span className="nle-media-btns">
                      <button
                        type="button"
                        className={`nle-mini-btn ${open ? 'on' : ''}`}
                        title="Footage analysis (vision + scenes)"
                        disabled={a.missing}
                        onClick={() => toggleAnalysis(a.id)}
                      >
                        ✦
                      </button>
                      <button
                        type="button"
                        className="nle-mini-btn"
                        title={a.linked ? 'Remove from project (original file is not deleted)' : 'Remove clip and delete the uploaded copy'}
                        onClick={() => onDeleteAsset(a)}
                      >
                        🗑
                      </button>
                    </span>
                  </div>
                  {!a.missing && (
                    <div className="nle-media-detail-line" title={a.managed_path}>
                      {a.probe ? `${a.probe.width}x${a.probe.height} | ${String(a.probe.vcodec || '').toUpperCase()} | ${Number(a.probe.fps || 0).toFixed(0)}fps | ` : ''}
                      {(a.size_bytes / 1e6).toFixed(1)} MB
                    </div>
                  )}
                </div>
                {a.missing && (
                  <div className="nle-media-missing">
                    <span className="nle-missing-title">Registered location</span>
                    <code title={a.managed_path}>{a.managed_path}</code>
                    <button type="button" className="nle-small-btn" onClick={() => openRelink(a)}>
                      Relink Media
                    </button>
                  </div>
                )}
                {open && (
                  <div className="nle-analysis">
                    {an === 'loading' || !an ? (
                      <>
                        <span className="nle-muted" role="status">
                          {analysisProgress[a.id] ? `Analysis ${analysisProgress[a.id]}…` : 'Analysis queued…'}
                        </span>
                        {analysisJobs[a.id] && (
                          <button
                            type="button"
                            className="nle-small-btn"
                            onClick={() => { void api.cancelJob(analysisJobs[a.id]).catch(() => {}) }}
                          >
                            Cancel analysis
                          </button>
                        )}
                      </>
                    ) : 'error' in (an as object) ? (
                      <>
                        <span className="nle-error-text">{(an as { error: string }).error}</span>
                        <button type="button" className="nle-small-btn" onClick={() => refreshAnalysis(a.id)}>
                          Retry analysis
                        </button>
                      </>
                    ) : (
                      <>
                        {(an as AssetAnalysis).vision?.used ? (
                          <p className="nle-analysis-text">{(an as AssetAnalysis).vision.summary}</p>
                        ) : (
                          <p className="nle-analysis-text nle-muted">
                            Vision unavailable: {(an as AssetAnalysis).vision?.reason || 'no vision provider'}
                          </p>
                        )}
                        <div className="nle-analysis-meta">
                          Scenes: {((an as AssetAnalysis).scenes || []).length
                            ? (an as AssetAnalysis).scenes.slice(0, 6).map((s) => `${s.toFixed(1)}s`).join(', ')
                            : 'none detected'}
                        </div>
                        <button type="button" className="nle-small-btn" onClick={() => refreshAnalysis(a.id)}>
                          Refresh analysis
                        </button>
                      </>
                    )}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      )}
      {previewAsset && (
        <div className="nle-media-preview">
          <div className="nle-media-preview-head">
            <strong title={previewAsset.managed_path}>{previewAsset.filename}</strong>
            <button type="button" className="nle-mini-btn" onClick={() => setPreviewAsset(null)} aria-label="Close source preview">x</button>
          </div>
          <video
            key={`${previewAsset.id}-${previewAsset.managed_path}`}
            controls
            preload="metadata"
            src={String(previewAsset.probe?.vcodec || '').toLowerCase() === 'hevc' || !['h264','vp8','vp9','av1'].includes(String(previewAsset.probe?.vcodec || '').toLowerCase())
              ? api.mediaProxyUrl(projectId, previewAsset.id)
              : api.mediaStreamUrl(projectId, previewAsset.id)}
          />
          <div className="nle-media-preview-meta">
            {previewAsset.probe ? `${previewAsset.probe.width}x${previewAsset.probe.height} | ${String(previewAsset.probe.vcodec || '').toUpperCase()} | ${Number(previewAsset.probe.fps || 0).toFixed(0)}fps | ${Number(previewAsset.probe.duration || 0).toFixed(1)}s` : 'no probe'}
            {' | '}{previewAsset.linked ? 'LINKED original' : 'uploaded copy'}
          </div>
        </div>
      )}
      {relinkAsset && (
        <ConfirmDialog
          title={`Relink '${relinkAsset.filename}'`}
          message={
            <>
              <p>The original was registered at:</p>
              <code className="nle-relink-old">{relinkAsset.managed_path}</code>
              <p>
                Enter its new location. The asset ID, timeline clips and settings stay the same; AI-VID only
                updates the reference after validating the file.
              </p>
            </>
          }
          confirmLabel="Relink"
          busy={relinkBusy}
          error={relinkError}
          onConfirm={() => void submitRelink()}
          onCancel={() => {
            if (relinkBusy) return
            setRelinkAsset(null)
            setRelinkPath('')
            setRelinkError('')
          }}
        >
          <input
            className="nle-relink-input"
            placeholder="D:\Footage\ride.mp4"
            value={relinkPath}
            onChange={(e) => { setRelinkPath(e.target.value); setRelinkCheck(null); setRelinkError('') }}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault()
                void submitRelink()
              }
            }}
            aria-label="New path to the original video"
            autoFocus
          />
          {relinkCheck && (
            <div className={`library-compare ${relinkCheck.matches ? 'ok' : 'bad'}`}>
              <strong>{relinkCheck.matches ? 'Replacement matches the registered clip.' : 'Replacement does NOT match:'}</strong>
              {!relinkCheck.matches && <ul>{relinkCheck.mismatches.map((m) => <li key={m}>{m}</li>)}</ul>}
              <table>
                <thead><tr><th></th><th>Registered</th><th>New file</th></tr></thead>
                <tbody>
                  <tr><td>Duration</td><td>{String(relinkCheck.old.duration ?? '-')}s</td><td>{String(relinkCheck.new.duration ?? '-')}s</td></tr>
                  <tr><td>Resolution</td><td>{relinkCheck.old.width}x{relinkCheck.old.height}</td><td>{relinkCheck.new.width}x{relinkCheck.new.height}</td></tr>
                  <tr><td>Codec</td><td>{relinkCheck.old.vcodec || '-'}</td><td>{relinkCheck.new.vcodec || '-'}</td></tr>
                  <tr><td>Size</td><td>{fmtBytes(relinkCheck.old.size_bytes)}</td><td>{fmtBytes(relinkCheck.new.size_bytes)}</td></tr>
                </tbody>
              </table>
            </div>
          )}
        </ConfirmDialog>
      )}
    </div>
  )
}

function MusicRow({
  projectId,
  file,
  sizeBytes,
  linked,
  missing,
  onAdd,
  onDuration,
}: {
  projectId: string
  file: string
  sizeBytes: number
  linked?: boolean
  missing?: boolean
  onAdd: () => void
  onDuration: (dur: number) => void
}) {
  const [dur, setDur] = useState<number | null>(null)
  const [auditioning, setAuditioning] = useState(false)
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const toggleAudition = () => {
    if (!audioRef.current) {
      const a = new Audio(api.musicStreamUrl(projectId, file))
      a.onended = () => setAuditioning(false)
      audioRef.current = a
    }
    if (auditioning) {
      audioRef.current.pause()
      setAuditioning(false)
    } else {
      audioRef.current.currentTime = 0
      audioRef.current.play().then(() => setAuditioning(true)).catch(() => setAuditioning(false))
    }
  }
  useEffect(() => () => { audioRef.current?.pause() }, [file])
  useEffect(() => {
    let alive = true
    api
      .getWaveform(api.musicWaveformUrl(projectId, file))
      .then((w) => {
        if (!alive) return
        const d = Number(w.duration_s || 0)
        setDur(d)
        if (d > 0) onDuration(d)
      })
      .catch(() => {})
    return () => {
      alive = false
    }
  }, [projectId, file]) // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div
      className="nle-music-row"
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData('application/x-music', file)
        e.dataTransfer.effectAllowed = 'copy'
      }}
      title={`${file} — drag to the music track`}
    >
      <div className="nle-music-wave">
        <Waveform url={api.musicWaveformUrl(projectId, file)} inS={0} durationS={dur ?? 30} color="#43e08a" />
      </div>
      <div className="nle-music-meta">
        <span className="nle-media-name">{file}{linked ? ' ? linked' : ''}{missing ? ' ? missing' : ''}</span>
        <span className="nle-muted nle-tiny">
          {dur != null ? fmtTime(dur) : `${(sizeBytes / 1e6).toFixed(1)} MB`}
        </span>
      </div>
      <button type="button" className="nle-small-btn" onClick={toggleAudition} title={auditioning ? 'Stop audition' : 'Audition music'}>{auditioning ? '?' : '?'}</button>
      <button type="button" className="nle-small-btn" onClick={onAdd} title="Add music at playhead">+ Add</button>
    </div>
  )
}

function AudioTab(props: LeftPanelProps) {
  const { projectId, musicFiles, uploadingMusic, onUploadMusic, onAddMusicAtPlayhead, onMusicDuration, doc, selectedClipId, onLinkMusic } = props
  const fileRef = useRef<HTMLInputElement | null>(null)
  const [showLink, setShowLink] = useState(false)
  const [linkPath, setLinkPath] = useState('')
  const [linkBusy, setLinkBusy] = useState(false)
  const submitLink = async () => {
    if (!onLinkMusic || !linkPath.trim() || linkBusy) return
    setLinkBusy(true)
    const ok = await onLinkMusic(linkPath.trim())
    setLinkBusy(false)
    if (ok) { setLinkPath(''); setShowLink(false) }
  }
  return (
    <div className="nle-panel">
      <div className="nle-panel-actions">
        <button type="button" className="nle-primary-btn" onClick={() => fileRef.current?.click()} disabled={uploadingMusic}>
          {uploadingMusic ? 'Uploading...' : '? Upload Music'}
        </button>
        <button type="button" className="nle-ghost-btn" onClick={() => setShowLink((v) => !v)} title="Reference an existing audio file in place ? no copy">Link Music File</button>
        <input
          ref={fileRef}
          type="file"
          accept="audio/*,.mp3,.wav,.m4a,.aac,.flac,.ogg"
          style={{ display: 'none' }}
          onChange={(e) => {
            const f = e.target.files?.[0]
            if (f) onUploadMusic(f)
            e.target.value = ''
          }}
        />
      </div>
      {showLink && (
        <div className="nle-path-box">
          <div className="nle-path-row">
            <input
              placeholder="D:\Music\track.mp3"
              value={linkPath}
              onChange={(e) => setLinkPath(e.target.value)}
              aria-label="Path to existing audio file"
              onKeyDown={(e) => { if (e.key === 'Enter') void submitLink() }}
            />
            <button type="button" className="nle-small-btn" disabled={linkBusy || !linkPath.trim()} onClick={() => void submitLink()}>
              {linkBusy ? '…' : 'Link'}
            </button>
          </div>
          <p className="nle-link-hint">Links the original audio file in place — no copy, no project AUDIO folder needed.</p>
        </div>
      )}
      <p className="nle-drop-hint">…or drag &amp; drop audio files anywhere in this panel to upload them.</p>
      {musicFiles.length === 0 ? (
        <p className="nle-hint">No music uploaded yet. Add a licensed or commercial track, then drag it to the Music track or click “Add”.</p>
      ) : (
        <div className="nle-music-list">
          {musicFiles.map((m) => (
            <MusicRow
              key={m.file}
              projectId={projectId}
              file={m.file}
              sizeBytes={m.size_bytes}
              linked={m.linked}
              missing={m.missing}
              onAdd={() => onAddMusicAtPlayhead(m.file)}
              onDuration={(d) => onMusicDuration(m.file, d)}
            />
          ))}
        </div>
      )}
      {(() => {
        const ref = findClip(doc, selectedClipId)
        const mclip = ref && ref.clip.kind === 'music' ? ref.clip : null
        if (!mclip) return <p className="nle-hint">Select a music clip on the timeline to adjust its volume and fades.</p>
        return (
          <div className="nle-form nle-music-controls">
            <div className="nle-selected-label">Selected music: <strong>{mclip.file}</strong></div>
            <label className="nle-field"><span>Volume {mclip.volume.toFixed(2)}</span>
              <input type="range" min={0} max={3} step={0.05} defaultValue={mclip.volume} onPointerUp={(e) => props.onUpdateMusicClip?.(mclip.id, { volume: Number((e.target as HTMLInputElement).value) }, 'Music volume')} aria-label="Music clip volume" />
            </label>
            <label className="nle-field"><span>Fade in {mclip.fade_in_s.toFixed(2)}s</span>
              <input type="range" min={0} max={10} step={0.1} defaultValue={mclip.fade_in_s} onPointerUp={(e) => props.onUpdateMusicClip?.(mclip.id, { fade_in_s: Number((e.target as HTMLInputElement).value) }, 'Music fade in')} aria-label="Music fade in" />
            </label>
            <label className="nle-field"><span>Fade out {mclip.fade_out_s.toFixed(2)}s</span>
              <input type="range" min={0} max={10} step={0.1} defaultValue={mclip.fade_out_s} onPointerUp={(e) => props.onUpdateMusicClip?.(mclip.id, { fade_out_s: Number((e.target as HTMLInputElement).value) }, 'Music fade out')} aria-label="Music fade out" />
            </label>
          </div>
        )
      })()}
      <p className="nle-hint">Music files stay inside this project?s AUDIO/music folder and are referenced by filename.</p>
    </div>
  )
}

function TitlesTab(props: LeftPanelProps) {
  const { doc, selectedClipId, onSelectClip, onAddTitle, onUpdateTitle, onDeleteSelected } = props
  const titleClips: TitleClip[] = []
  for (const trk of doc.tracks) {
    if (trk.kind !== 'title') continue
    for (const c of trk.clips) if (c.kind === 'title') titleClips.push(c)
  }
  titleClips.sort((a, b) => a.timeline_start_s - b.timeline_start_s)
  const selected = findClip(doc, selectedClipId)
  const title = selected && selected.clip.kind === 'title' ? (selected.clip as TitleClip) : null

  const [text, setText] = useState('')
  const [position, setPosition] = useState<TitleStyle['position']>('center')
  const [color, setColor] = useState('#ffffff')
  const [sizePx, setSizePx] = useState(72)
  const [duration, setDuration] = useState(3)
  const [bgOpacity, setBgOpacity] = useState(0.55)
  const [font, setFont] = useState<'sans' | 'serif' | 'mono'>('sans')
  const [align, setAlign] = useState<'left' | 'center' | 'right'>('center')
  const [animation, setAnimation] = useState<'none' | 'fade'>('fade')
  const applyPreset = (preset: 'basic' | 'lower' | 'intro' | 'outro') => {
    if (!title) return
    const map = {
      basic: { position: 'center' as const, size_px: 72, background_opacity: 0.55, align: 'center' as const, font: 'sans' as const, animation: 'fade' as const, duration_s: 3 },
      lower: { position: 'bottom' as const, size_px: 44, background_opacity: 0.7, align: 'left' as const, font: 'sans' as const, animation: 'fade' as const, duration_s: 4 },
      intro: { position: 'center' as const, size_px: 96, background_opacity: 0.35, align: 'center' as const, font: 'serif' as const, animation: 'fade' as const, duration_s: 2.5 },
      outro: { position: 'bottom' as const, size_px: 60, background_opacity: 0.5, align: 'center' as const, font: 'sans' as const, animation: 'fade' as const, duration_s: 3 },
    }
    const p = map[preset]
    setPosition(p.position)
    setSizePx(p.size_px)
    setBgOpacity(p.background_opacity)
    setAlign(p.align)
    setFont(p.font)
    setAnimation(p.animation)
    setDuration(p.duration_s)
  }

  useEffect(() => {
    if (!title) return
    setText(title.text)
    setPosition(title.style.position)
    setColor(title.style.color)
    setSizePx(title.style.size_px)
    setDuration(title.duration_s)
    setBgOpacity(title.style.background_opacity)
    setFont(title.style.font || 'sans')
    setAlign(title.style.align || 'center')
    setAnimation(title.style.animation || 'fade')
  }, [title?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!title) return
    setText(title.text)
    setPosition(title.style.position)
    setColor(title.style.color)
    setSizePx(title.style.size_px)
    setDuration(title.duration_s)
    setBgOpacity(title.style.background_opacity)
    setFont(title.style.font || 'sans')
    setAlign(title.style.align || 'center')
    setAnimation(title.style.animation || 'fade')
  }, [title?.text, title?.style.position, title?.style.color, title?.style.size_px, title?.style.background_opacity, title?.style.font, title?.style.align, title?.style.animation, title?.duration_s]) // eslint-disable-line react-hooks/exhaustive-deps

  const dirty =
    title != null &&
    (text !== title.text ||
      position !== title.style.position ||
      color.toLowerCase() !== title.style.color.toLowerCase() ||
      sizePx !== title.style.size_px ||
      Math.abs(duration - title.duration_s) > 0.01 ||
      Math.abs(bgOpacity - title.style.background_opacity) > 0.01 ||
      font !== (title.style.font || 'sans') ||
      align !== (title.style.align || 'center') ||
      animation !== (title.style.animation || 'fade'))

  const apply = () => {
    if (!title || !dirty) return
    const cleanText = text.trim() || title.text
    onUpdateTitle(
      title.id,
      {
        text: cleanText,
        style: { position, color, size_px: Math.round(sizePx), background_opacity: bgOpacity, font, align, animation },
        duration_s: Math.max(0.3, Number(duration.toFixed(2))),
      },
      `Edit title '${cleanText.slice(0, 24)}'`,
    )
  }

  return (
    <div className="nle-panel">
      <div className="nle-panel-actions">
        <button type="button" className="nle-primary-btn" onClick={onAddTitle}>T Add title at playhead</button>
      </div>
      {title && (
        <div className="nle-preset-row" aria-label="Title presets">
          {(['basic', 'lower', 'intro', 'outro'] as const).map((p) => (
            <button key={p} type="button" className="nle-small-btn" onClick={() => applyPreset(p)}>{p === 'lower' ? 'Lower third' : p[0].toUpperCase() + p.slice(1)}</button>
          ))}
        </div>
      )}
      {titleClips.length > 0 && (
        <div className="nle-title-list">
          {titleClips.map((c) => (
            <button
              key={c.id}
              type="button"
              className={`nle-title-item ${selectedClipId === c.id ? 'active' : ''}`}
              onClick={() => onSelectClip(c.id)}
            >
              <span className="nle-clip-t">T</span>
              <span className="nle-title-item-text">{c.text}</span>
              <span className="nle-muted nle-tiny">{fmtTime(c.timeline_start_s)}</span>
            </button>
          ))}
        </div>
      )}
      {title ? (
        <div className="nle-form">
          <label className="nle-field">
            <span>Text</span>
            <input
              value={text}
              maxLength={240}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') apply()
              }}
            />
          </label>
          <label className="nle-field">
            <span>Position</span>
            <div className="nle-seg">
              {(['top', 'center', 'bottom'] as const).map((p) => (
                <button key={p} type="button" className={position === p ? 'active' : ''} onClick={() => setPosition(p)}>
                  {p[0].toUpperCase() + p.slice(1)}
                </button>
              ))}
            </div>
          </label>
          <div className="nle-field-row">
            <label className="nle-field">
              <span>Color</span>
              <input type="color" value={color} onChange={(e) => setColor(e.target.value)} />
            </label>
            <label className="nle-field">
              <span>Size {Math.round(sizePx)}px</span>
              <input type="range" min={12} max={240} step={1} value={sizePx} onChange={(e) => setSizePx(Number(e.target.value))} />
            </label>
          </div>
          <label className="nle-field">
            <span>Duration {duration.toFixed(1)}s (start {fmtTime(title.timeline_start_s)})</span>
            <input
              type="range"
              min={0.3}
              max={Math.max(8, Math.round(timelineDuration(doc)))}
              step={0.1}
              value={Math.min(duration, Math.max(8, timelineDuration(doc)))}
              onChange={(e) => setDuration(Number(e.target.value))}
            />
          </label>
          <div className="nle-field-row">
            <label className="nle-field"><span>Font</span>
              <select value={font} onChange={(e) => setFont(e.target.value as 'sans' | 'serif' | 'mono')}>
                <option value="sans">Sans</option><option value="serif">Serif</option><option value="mono">Mono</option>
              </select>
            </label>
            <label className="nle-field"><span>Align</span>
              <select value={align} onChange={(e) => setAlign(e.target.value as 'left' | 'center' | 'right')}>
                <option value="left">Left</option><option value="center">Center</option><option value="right">Right</option>
              </select>
            </label>
            <label className="nle-field"><span>Animation</span>
              <select value={animation} onChange={(e) => setAnimation(e.target.value as 'none' | 'fade')}>
                <option value="fade">Fade</option><option value="none">None</option>
              </select>
            </label>
          </div>
          <label className="nle-field">
            <span>Background opacity {Math.round(bgOpacity * 100)}%</span>
            <input type="range" min={0} max={1} step={0.05} value={bgOpacity} onChange={(e) => setBgOpacity(Number(e.target.value))} />
          </label>
          <div className="nle-form-actions">
            <button type="button" className="nle-primary-btn" onClick={apply} disabled={!dirty}>Apply</button>
            <button type="button" className="nle-ghost-btn danger" onClick={onDeleteSelected}>Delete title</button>
          </div>
        </div>
      ) : (
        <p className="nle-hint">
          {titleClips.length === 0
            ? 'No titles yet. Add a title at the playhead, then edit its text, position, color and size here.'
            : 'Select a title clip on the timeline or in the list above to edit it.'}
        </p>
      )}
    </div>
  )
}

function TransitionsTab(props: LeftPanelProps) {
  const { doc, selectedClipId, onTransition } = props
  const selected = findClip(doc, selectedClipId)
  const clip = selected && selected.clip.kind === 'media' ? (selected.clip as MediaClip) : null
  const [dur, setDur] = useState(0.5)
  const [alignment, setAlignment] = useState<'center' | 'start' | 'end'>('center')
  useEffect(() => {
    if (!clip) return
    const tr = clip.transition_in ?? clip.transition_out
    setDur(tr?.duration_s ?? 0.5)
    setAlignment(tr?.alignment ?? 'center')
  }, [clip?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!clip) {
    return (
      <div className="nle-panel">
        <p className="nle-hint">Select a video clip on the timeline to add fade transitions at its edges.</p>
      </div>
    )
  }
  const hasIn = Boolean(clip.transition_in)
  const hasOut = Boolean(clip.transition_out)
  const ordered = findClip(doc, clip.id)?.track.clips.slice().sort((a, b) => a.timeline_start_s - b.timeline_start_s) ?? []
  const pos = ordered.findIndex((c) => c.id === clip.id)
  const hasNext = pos >= 0 && pos + 1 < ordered.length
  const hasBetween = hasOut && hasNext && Boolean((ordered[pos + 1] as MediaClip).transition_in)
  const maxDur = Math.max(0.3, Math.min(1.5, clip.duration_s / 2))
  const safeDur = Math.min(dur, maxDur)
  const setDuration = (d: number) => {
    setDur(d)
    const clamped = Math.min(d, maxDur)
    if (hasIn) onTransition(clip.id, 'in', true, clamped, alignment)
    if (hasOut) onTransition(clip.id, 'out', true, clamped, alignment)
    if (hasBetween) onTransition(clip.id, 'between', true, clamped, alignment)
  }
  return (
    <div className="nle-panel">
      <div className="nle-selected-label">
        Selected: <strong>{clip.name || clip.asset_id}</strong> · {clip.duration_s.toFixed(1)}s
      </div>
      <div className="nle-tx-card">
        <div className="nle-tx-head">
          <span>Fade in</span>
          <button
            type="button"
            className={`nle-small-btn ${hasIn ? 'active' : ''}`}
            onClick={() => onTransition(clip.id, 'in', !hasIn, safeDur, alignment)}
          >
            {hasIn ? 'On · remove' : 'Add fade in'}
          </button>
        </div>
        <p className="nle-hint">Scene fades from the background color when the clip starts.</p>
      </div>
      <div className="nle-tx-card">
        <div className="nle-tx-head">
          <span>Fade out</span>
          <button
            type="button"
            className={`nle-small-btn ${hasOut ? 'active' : ''}`}
            onClick={() => onTransition(clip.id, 'out', !hasOut, safeDur, alignment)}
          >
            {hasOut ? 'On · remove' : 'Add fade out'}
          </button>
        </div>
        <p className="nle-hint">Scene fades to the background color before the clip ends.</p>
      </div>
      <label className="nle-field">
        <span>Fade duration: {safeDur.toFixed(2)}s (max {maxDur.toFixed(2)}s)</span>
        <select value={String(safeDur)} onChange={(e) => setDuration(Number(e.target.value))}>
          {[0.3, 0.5, 0.8, 1.0, 1.5].filter((d) => d <= maxDur + 0.001).map((d) => (
            <option key={d} value={d}>{d.toFixed(1)}s</option>
          ))}
        </select>
      </label>
      <label className="nle-field"><span>Alignment</span>
        <select value={alignment} onChange={(e) => setAlignment(e.target.value as 'center' | 'start' | 'end')}>
          <option value="center">Center</option><option value="start">Start</option><option value="end">End</option>
        </select>
      </label>
      {hasNext && (
        <div className="nle-tx-card">
          <div className="nle-tx-head"><span>Between this clip and next</span>
            <button type="button" className={`nle-mini-btn ${hasBetween ? 'on' : ''}`} onClick={() => onTransition(clip.id, 'between', !hasBetween, safeDur, alignment)}>{hasBetween ? 'On' : 'Off'}</button>
          </div>
          <p className="nle-hint">Applies the fade out to this clip and fade in to the adjacent next clip on this track.</p>
        </div>
      )}
      <p className="nle-hint">Fade transitions are supported (in, out and between adjacent clips).</p>
    </div>
  )
}

function EffectRow({
  fx,
  onUpdate,
  onRemove,
}: {
  fx: Effect
  onUpdate: (value: number) => void
  onRemove: () => void
}) {
  const def = EFFECT_DEFS.find((d) => d.type === fx.type)
  const [val, setVal] = useState(effectValue(fx))
  useEffect(() => {
    setVal(effectValue(fx))
  }, [fx.id, fx.params.value]) // eslint-disable-line react-hooks/exhaustive-deps
  if (!def) return null
  const commit = () => {
    if (Math.abs(val - effectValue(fx)) > 1e-6) onUpdate(val)
  }
  return (
    <div className="nle-fx-card active">
      <div className="nle-fx-head">
        <span>{def.label}</span>
        <button type="button" className="nle-mini-btn" title="Remove effect" onClick={onRemove}>×</button>
      </div>
      {def.hasValue && (
        <div className="nle-fx-slider">
          <input
            type="range"
            min={def.min}
            max={def.max}
            step={def.step}
            value={val}
            onChange={(e) => setVal(Number(e.target.value))}
            onPointerUp={commit}
            onKeyUp={commit}
            onBlur={commit}
            aria-label={`${def.label} value`}
          />
          <em>{val.toFixed(2)}</em>
        </div>
      )}
    </div>
  )
}

function EffectsTab(props: LeftPanelProps) {
  const { doc, selectedClipId, onAddEffect, onUpdateEffect, onRemoveEffect, onResetEffects } = props
  const selected = findClip(doc, selectedClipId)
  const clip = selected && selected.clip.kind === 'media' ? (selected.clip as MediaClip) : null
  if (!clip) {
    return (
      <div className="nle-panel">
        <p className="nle-hint">Select a video clip on the timeline to add effects (brightness, contrast, saturation, grayscale, blur, vignette).</p>
      </div>
    )
  }
  const full = clip.effects.length >= MAX_EFFECTS
  return (
    <div className="nle-panel">
      <div className="nle-selected-label">
        Selected: <strong>{clip.name || clip.asset_id}</strong> · {clip.effects.length}/{MAX_EFFECTS} effects
      </div>
      {clip.effects.length > 0 && (
        <div className="nle-fx-list">
          {clip.effects.map((fx) => (
            <EffectRow
              key={fx.id}
              fx={fx}
              onUpdate={(v) => onUpdateEffect(clip.id, fx.id, v)}
              onRemove={() => onRemoveEffect(clip.id, fx.id)}
            />
          ))}
        </div>
      )}
      {clip.effects.length > 0 && (
        <button type="button" className="nle-ghost-btn danger" onClick={() => onResetEffects?.(clip.id)}>Reset all effects</button>
      )}
      <div className="nle-fx-add-list">
        {EFFECT_DEFS.filter((d) => !clip.effects.some((f) => f.type === d.type)).map((d) => (
          <button
            key={d.type}
            type="button"
            className="nle-fx-add"
            disabled={full}
            onClick={() => onAddEffect(clip.id, d.type, d.default)}
          >
            <span>+ {d.label}</span>
            {d.hasValue && <em>default {d.default}</em>}
          </button>
        ))}
        {full && <p className="nle-hint">Effect limit reached on this clip (8). Remove one to add another.</p>}
      </div>
      <p className="nle-hint">Effects apply to the selected clip only, in the order listed, and are rendered by FFmpeg.</p>
    </div>
  )
}
