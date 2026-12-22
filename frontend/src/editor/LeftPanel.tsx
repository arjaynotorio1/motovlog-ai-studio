import { useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../api'
import type { AssetAnalysis, MediaAsset, MusicFile } from '../api'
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
  onUploadFootage: (file: File) => void
  onImportPath: (path: string) => Promise<boolean>
  onDeleteAsset: (asset: MediaAsset) => void
  onAddAssetAtPlayhead: (asset: MediaAsset) => void
  musicFiles: MusicFile[]
  uploadingMusic: boolean
  onUploadMusic: (file: File) => void
  onAddMusicAtPlayhead: (file: string) => void
  musicDur: Record<string, number>
  onMusicDuration: (file: string, dur: number) => void
  doc: PlanDoc
  selectedClipId: string | null
  onSelectClip: (clipId: string) => void
  onAddTitle: () => void
  onUpdateTitle: (clipId: string, patch: Record<string, unknown>, label: string) => void
  onDeleteSelected: () => void
  onTransition: (clipId: string, edge: 'in' | 'out', enabled: boolean, duration: number) => void
  onAddEffect: (clipId: string, type: string, value: number) => void
  onUpdateEffect: (clipId: string, effectId: string, value: number) => void
  onRemoveEffect: (clipId: string, effectId: string) => void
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

export default function LeftPanel(props: LeftPanelProps) {
  const { tab, onTab } = props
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
            onClick={() => onTab(t.id)}
          >
            <TabIcon name={t.icon} />
            <span>{t.label}</span>
          </button>
        ))}
      </div>
      <div className="nle-tab-body">
        {tab === 'media' && <MediaTab {...props} />}
        {tab === 'audio' && <AudioTab {...props} />}
        {tab === 'titles' && <TitlesTab {...props} />}
        {tab === 'transitions' && <TransitionsTab {...props} />}
        {tab === 'effects' && <EffectsTab {...props} />}
      </div>
    </aside>
  )
}

function MediaTab(props: LeftPanelProps) {
  const { projectId, assets, uploading, onUploadFootage, onImportPath, onDeleteAsset, onAddAssetAtPlayhead } = props
  const [query, setQuery] = useState('')
  const [showPath, setShowPath] = useState(false)
  const [path, setPath] = useState('')
  const [pathBusy, setPathBusy] = useState(false)
  const [analysisOpen, setAnalysisOpen] = useState<string | null>(null)
  const [analysis, setAnalysis] = useState<Record<string, AssetAnalysis | 'loading' | { error: string }>>({})
  const fileRef = useRef<HTMLInputElement | null>(null)

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return assets
    return assets.filter((a) => a.filename.toLowerCase().includes(q))
  }, [assets, query])

  const toggleAnalysis = async (assetId: string) => {
    if (analysisOpen === assetId) {
      setAnalysisOpen(null)
      return
    }
    setAnalysisOpen(assetId)
    if (analysis[assetId] && analysis[assetId] !== 'loading' && !('error' in (analysis[assetId] as object))) return
    setAnalysis((prev) => ({ ...prev, [assetId]: 'loading' }))
    try {
      const data = await api.getAnalysis(projectId, assetId)
      setAnalysis((prev) => ({ ...prev, [assetId]: data }))
    } catch (e: any) {
      setAnalysis((prev) => ({ ...prev, [assetId]: { error: e.message || 'analysis failed' } }))
    }
  }

  const refreshAnalysis = async (assetId: string) => {
    setAnalysis((prev) => ({ ...prev, [assetId]: 'loading' }))
    try {
      const data = await api.refreshAnalysis(projectId, assetId)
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

  return (
    <div className="nle-panel">
      <div className="nle-panel-actions">
        <button type="button" className="nle-primary-btn" onClick={() => fileRef.current?.click()} disabled={uploading}>
          {uploading ? 'Importing…' : '↑ Import Media'}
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
        <button type="button" className="nle-ghost-btn" onClick={() => setShowPath((v) => !v)}>Add by path</button>
      </div>
      {showPath && (
        <div className="nle-path-row">
          <input
            placeholder="C:\path\to\clip.mp4"
            value={path}
            onChange={(e) => setPath(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') submitPath()
            }}
          />
          <button type="button" className="nle-small-btn" onClick={submitPath} disabled={pathBusy || !path.trim()}>
            {pathBusy ? '…' : 'Add'}
          </button>
        </div>
      )}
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
            ? 'No footage yet. Import video clips to start editing — they will also appear on the V1 track.'
            : 'No clips match your search.'}
        </p>
      ) : (
        <div className="nle-media-grid">
          {filtered.map((a) => {
            const dur = Number(a.probe?.duration ?? 0)
            const an = analysis[a.id]
            const open = analysisOpen === a.id
            return (
              <div key={a.id} className="nle-media-card-wrap">
                <div
                  className="nle-media-card"
                  draggable
                  onDragStart={(e) => {
                    e.dataTransfer.setData('application/x-asset', a.id)
                    e.dataTransfer.effectAllowed = 'copy'
                  }}
                  title={`${a.filename}${dur ? ` · ${dur.toFixed(1)}s` : ''} — drag to the timeline`}
                >
                  <div className="nle-media-thumb">
                    <img src={api.mediaThumbUrl(projectId, a.id, Math.min(1, Math.max(0.2, dur / 3)))} alt="" draggable={false} loading="lazy" />
                    {dur > 0 && <span className="nle-media-dur">{fmtTime(dur)}</span>}
                    <button
                      type="button"
                      className="nle-media-add"
                      title="Add to timeline at playhead"
                      aria-label={`Add ${a.filename} at playhead`}
                      onClick={() => onAddAssetAtPlayhead(a)}
                    >
                      +
                    </button>
                  </div>
                  <div className="nle-media-meta">
                    <span className="nle-media-name">{a.filename}</span>
                    <span className="nle-media-btns">
                      <button
                        type="button"
                        className={`nle-mini-btn ${open ? 'on' : ''}`}
                        title="Footage analysis (vision + scenes)"
                        onClick={() => toggleAnalysis(a.id)}
                      >
                        ✦
                      </button>
                      <button
                        type="button"
                        className="nle-mini-btn"
                        title="Remove clip from project"
                        onClick={() => onDeleteAsset(a)}
                      >
                        🗑
                      </button>
                    </span>
                  </div>
                </div>
                {open && (
                  <div className="nle-analysis">
                    {an === 'loading' || !an ? (
                      <span className="nle-muted">Analyzing footage…</span>
                    ) : 'error' in (an as object) ? (
                      <span className="nle-error-text">{(an as { error: string }).error}</span>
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
    </div>
  )
}

function MusicRow({
  projectId,
  file,
  sizeBytes,
  onAdd,
  onDuration,
}: {
  projectId: string
  file: string
  sizeBytes: number
  onAdd: () => void
  onDuration: (dur: number) => void
}) {
  const [dur, setDur] = useState<number | null>(null)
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
        <span className="nle-media-name">{file}</span>
        <span className="nle-muted nle-tiny">
          {dur != null ? fmtTime(dur) : `${(sizeBytes / 1e6).toFixed(1)} MB`}
        </span>
      </div>
      <button type="button" className="nle-small-btn" onClick={onAdd} title="Add music at playhead">+ Add</button>
    </div>
  )
}

function AudioTab(props: LeftPanelProps) {
  const { projectId, musicFiles, uploadingMusic, onUploadMusic, onAddMusicAtPlayhead, onMusicDuration } = props
  const fileRef = useRef<HTMLInputElement | null>(null)
  return (
    <div className="nle-panel">
      <div className="nle-panel-actions">
        <button type="button" className="nle-primary-btn" onClick={() => fileRef.current?.click()} disabled={uploadingMusic}>
          {uploadingMusic ? 'Uploading…' : '↑ Upload Music'}
        </button>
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
              onAdd={() => onAddMusicAtPlayhead(m.file)}
              onDuration={(d) => onMusicDuration(m.file, d)}
            />
          ))}
        </div>
      )}
      <p className="nle-hint">Music files stay inside this project’s AUDIO/music folder and are referenced by filename.</p>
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

  useEffect(() => {
    if (!title) return
    setText(title.text)
    setPosition(title.style.position)
    setColor(title.style.color)
    setSizePx(title.style.size_px)
    setDuration(title.duration_s)
    setBgOpacity(title.style.background_opacity)
  }, [title?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!title) return
    setText(title.text)
    setPosition(title.style.position)
    setColor(title.style.color)
    setSizePx(title.style.size_px)
    setDuration(title.duration_s)
    setBgOpacity(title.style.background_opacity)
  }, [title?.text, title?.style.position, title?.style.color, title?.style.size_px, title?.style.background_opacity, title?.duration_s]) // eslint-disable-line react-hooks/exhaustive-deps

  const dirty =
    title != null &&
    (text !== title.text ||
      position !== title.style.position ||
      color.toLowerCase() !== title.style.color.toLowerCase() ||
      sizePx !== title.style.size_px ||
      Math.abs(duration - title.duration_s) > 0.01 ||
      Math.abs(bgOpacity - title.style.background_opacity) > 0.01)

  const apply = () => {
    if (!title || !dirty) return
    const cleanText = text.trim() || title.text
    onUpdateTitle(
      title.id,
      {
        text: cleanText,
        style: { position, color, size_px: Math.round(sizePx), background_opacity: bgOpacity },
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
  useEffect(() => {
    if (!clip) return
    setDur(clip.transition_in?.duration_s ?? clip.transition_out?.duration_s ?? 0.5)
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
  const maxDur = Math.max(0.3, Math.min(1.5, clip.duration_s / 2))
  const safeDur = Math.min(dur, maxDur)
  const setDuration = (d: number) => {
    setDur(d)
    const clamped = Math.min(d, maxDur)
    if (hasIn) onTransition(clip.id, 'in', true, clamped)
    if (hasOut) onTransition(clip.id, 'out', true, clamped)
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
            onClick={() => onTransition(clip.id, 'in', !hasIn, safeDur)}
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
            onClick={() => onTransition(clip.id, 'out', !hasOut, safeDur)}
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
      <p className="nle-hint">Only fade transitions are supported by the renderer in this version.</p>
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
  const { doc, selectedClipId, onAddEffect, onUpdateEffect, onRemoveEffect } = props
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
