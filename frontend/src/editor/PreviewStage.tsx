import { useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../api'
import type { MediaAsset, ProxyStatus } from '../api'
import type {
  Aspect,
  Framing,
  MediaClip,
  MusicClip,
  AudioClip,
  PlanDoc,
  TitleClip,
  Track,
} from './types'
import {
  activeClip,
  cutPoints,
  effectValue,
  hexToRgba,
  timelineDuration,
} from './types'

const BROWSER_SAFE_PIX_FMTS = new Set(['yuv420p', 'yuvj420p', 'nv12'])

function needsBrowserProxy(asset: MediaAsset | undefined, previewQuality = 'proxy-auto'): boolean {
  const probe = asset?.probe
  if (!probe) return false
  if (previewQuality === 'proxy-always') return Boolean(probe.vcodec)
  const vcodec = String(probe.vcodec || '').trim().toLowerCase()
  if (!vcodec) return false
  if (previewQuality === 'original') {
    if (vcodec === 'h264' || vcodec === 'avc1') {
      const pix = String(probe.pix_fmt || '').trim().toLowerCase()
      return Boolean(pix) && !BROWSER_SAFE_PIX_FMTS.has(pix)
    }
    return vcodec !== 'vp8' && vcodec !== 'vp9' && vcodec !== 'av1'
  }
  if (vcodec === 'h264' || vcodec === 'avc1') {
    const pix = String(probe.pix_fmt || '').trim().toLowerCase()
    return Boolean(pix) && !BROWSER_SAFE_PIX_FMTS.has(pix)
  }
  return vcodec !== 'vp8' && vcodec !== 'vp9' && vcodec !== 'av1'
}

function fadeFactor(start: number, dur: number, t: number, fadeIn = 0, fadeOut = 0): number {
  let f = 1
  if (fadeIn > 0) f = Math.min(f, Math.max(0, (t - start) / fadeIn))
  if (fadeOut > 0) f = Math.min(f, Math.max(0, (start + dur - t) / fadeOut))
  return Math.max(0, Math.min(1, f))
}

function useStageSize(aspect: Aspect) {
  const areaRef = useRef<HTMLDivElement | null>(null)
  const [size, setSize] = useState({ w: 480, h: 270 })
  const [aw, ah] = String(aspect || '9:16').split(':').map(Number)
  const ar = aw > 0 && ah > 0 ? aw / ah : 9 / 16
  useEffect(() => {
    const el = areaRef.current
    if (!el) return
    const update = () => {
      const rect = el.getBoundingClientRect()
      const cw = Math.max(80, rect.width - 16)
      const ch = Math.max(80, rect.height - 16)
      let w = cw
      let h = cw / ar
      if (h > ch) {
        h = ch
        w = ch * ar
      }
      setSize({ w: Math.round(w), h: Math.round(h) })
    }
    update()
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', update)
      return () => window.removeEventListener('resize', update)
    }
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [ar])
  return { areaRef, size }
}

function LayerVideo({
  src,
  clip,
  time,
  playing,
  framing,
  scale,
  opacity,
  playbackRate = 1,
}: {
  src: string | undefined
  clip: MediaClip | null
  time: number
  playing: boolean
  framing: Framing
  scale: number
  opacity: number
  playbackRate?: number
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const timeRef = useRef(time)
  timeRef.current = time

  useEffect(() => {
    const v = videoRef.current
    if (!v || !clip || !src) return
    const target = clip.in_s + (timeRef.current - clip.timeline_start_s) * (clip.speed || 1)
    if (v.readyState >= 1) {
      const maxT = Number.isFinite(v.duration) && v.duration > 0 ? v.duration - 0.02 : target
      const clamped = Math.max(0, Math.min(target, maxT))
      if (Math.abs(v.currentTime - clamped) > 0.14) {
        try {
          v.currentTime = clamped
        } catch {
          /* ignore */
        }
      }
    }
  }, [time, clip?.id, src]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const v = videoRef.current
    if (!v || !clip || !src) return
    v.playbackRate = Math.max(0.25, Math.min(4, (playbackRate || 1) * (clip?.speed || 1)))
    if (playing) {
      v.play().catch(() => {})
    } else {
      v.pause()
    }
  }, [playing, clip?.id, src, playbackRate])

  useEffect(() => {
    return () => {
      const v = videoRef.current
      if (v) v.pause()
    }
  }, [src])

  const filters: string[] = []
  let vignette = false
  let cropScale = 1
  if (clip) {
    for (const fx of clip.effects) {
      const val = effectValue(fx)
      if (fx.type === 'brightness') filters.push(`brightness(${Math.max(0, 1 + val)})`)
      else if (fx.type === 'contrast') filters.push(`contrast(${val})`)
      else if (fx.type === 'saturation') filters.push(`saturate(${val})`)
      else if (fx.type === 'grayscale') filters.push('grayscale(1)')
      else if (fx.type === 'blur') filters.push(`blur(${Math.max(0, val * scale)}px)`)
      else if (fx.type === 'vignette') vignette = true
      else if (fx.type === 'temperature') filters.push(`sepia(${Math.max(0, Math.min(1, Math.abs(val) * 0.35))}) hue-rotate(${val > 0 ? -8 : 8}deg)`)
      else if (fx.type === 'sharpen') filters.push(`contrast(${1 + Math.max(0, val) * 0.06})`)
      else if (fx.type === 'crop') cropScale = 1 / Math.max(0.1, 1 - 2 * Math.max(0, Math.min(0.45, val)))
    }
  }
  let transitionAlpha = 1
  if (clip) {
    const rel = time - clip.timeline_start_s
    const remain = clip.timeline_start_s + clip.duration_s - time
    const tIn = clip.transition_in
    const tOut = clip.transition_out
    if (tIn && tIn.duration_s > 0.01 && rel < tIn.duration_s) {
      transitionAlpha *= Math.max(0, Math.min(1, rel / tIn.duration_s))
    }
    if (tOut && tOut.duration_s > 0.01 && remain < tOut.duration_s) {
      transitionAlpha *= Math.max(0, Math.min(1, remain / tOut.duration_s))
    }
  }
  const alpha = clip ? clip.opacity * opacity * transitionAlpha : 0

  return (
    <div
      className="nle-layer-video"
      style={{
        opacity: clip ? alpha : 0,
        transform: `translate(${framing.offset_x * 50}%, ${framing.offset_y * 50}%) scale(${framing.zoom * cropScale})`,
      }}
    >
      <video
        ref={videoRef}
        src={src}
        muted
        playsInline
        preload="auto"
        draggable={false}
        style={{
          width: '100%',
          height: '100%',
          objectFit: framing.mode === 'fill' ? 'cover' : 'contain',
          display: 'block',
          filter: filters.length ? filters.join(' ') : undefined,
        }}
        onLoadedMetadata={() => {
          const v = videoRef.current
          if (!v || !clip || !src) return
          const target = clip.in_s + (timeRef.current - clip.timeline_start_s) * (clip.speed || 1)
          const maxT = Number.isFinite(v.duration) && v.duration > 0 ? v.duration - 0.02 : target
          try {
            v.currentTime = Math.max(0, Math.min(target, maxT))
          } catch {
            /* ignore */
          }
          if (playing) v.play().catch(() => {})
        }}
      />
      {vignette && <div className="nle-vignette" />}
    </div>
  )
}

function LayerAudio({
  src,
  clipStart,
  inS,
  time,
  playing,
  volume,
  playbackRate = 1,
  speed = 1,
}: {
  src: string | undefined
  clipStart: number
  inS: number
  time: number
  playing: boolean
  volume: number
  playbackRate?: number
  speed?: number
}) {
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const timeRef = useRef(time)
  timeRef.current = time
  const hasClip = Boolean(src)

  useEffect(() => {
    const a = audioRef.current
    if (!a) return
    if (!hasClip) {
      a.pause()
      return
    }
    const target = inS + (timeRef.current - clipStart) * speed
    if (a.readyState >= 1) {
      const maxT = Number.isFinite(a.duration) && a.duration > 0 ? a.duration - 0.02 : target
      const clamped = Math.max(0, Math.min(target, maxT))
      if (Math.abs(a.currentTime - clamped) > 0.14) {
        try {
          a.currentTime = clamped
        } catch {
          /* ignore */
        }
      }
    }
  }, [time, src, clipStart, inS, hasClip])

  useEffect(() => {
    const a = audioRef.current
    if (!a) return
    a.playbackRate = Math.max(0.25, Math.min(4, (playbackRate || 1) * (speed || 1)))
    if (playing && hasClip) a.play().catch(() => {})
    else a.pause()
  }, [playing, src, hasClip, playbackRate, speed])

  useEffect(() => {
    const a = audioRef.current
    if (a) a.volume = Math.max(0, Math.min(1, volume))
  }, [volume, src])

  useEffect(() => {
    return () => {
      const a = audioRef.current
      if (a) a.pause()
    }
  }, [src])

  return (
    <audio
      ref={audioRef}
      src={src}
      preload="auto"
      onLoadedMetadata={() => {
        const a = audioRef.current
        if (!a || !hasClip) return
        const target = inS + (timeRef.current - clipStart) * speed
        const maxT = Number.isFinite(a.duration) && a.duration > 0 ? a.duration - 0.02 : target
        try {
          a.currentTime = Math.max(0, Math.min(target, maxT))
        } catch {
          /* ignore */
        }
        if (playing) a.play().catch(() => {})
      }}
    />
  )
}

function FramingControls({
  framing,
  onCommit,
  onClose,
}: {
  framing: Framing
  onCommit: (patch: Partial<Framing>) => void
  onClose: () => void
}) {
  const [draft, setDraft] = useState<Framing>(framing)
  useEffect(() => {
    setDraft(framing)
  }, [framing])
  const commit = (patch: Partial<Framing>) => {
    const next = { ...draft, ...patch }
    setDraft(next)
    onCommit(patch)
  }
  return (
    <div className="nle-framing-pop" role="dialog" aria-label="Per-version framing">
      <div className="nle-framing-head">
        <strong>Framing · {framing.mode === 'fill' ? 'Fill (crop)' : 'Fit (letterbox)'}</strong>
        <button type="button" className="nle-icon-btn" onClick={onClose} aria-label="Close framing">×</button>
      </div>
      <div className="nle-seg">
        <button type="button" className={draft.mode === 'fill' ? 'active' : ''} onClick={() => commit({ mode: 'fill' })}>Fill</button>
        <button type="button" className={draft.mode === 'fit' ? 'active' : ''} onClick={() => commit({ mode: 'fit' })}>Fit</button>
      </div>
      <label className="nle-framing-row">
        <span>Zoom</span>
        <input
          type="range" min={1} max={3} step={0.01} value={draft.zoom}
          onChange={(e) => setDraft({ ...draft, zoom: Number(e.target.value) })}
          onPointerUp={() => commit({})}
          onKeyUp={() => commit({})}
          aria-label="Zoom"
        />
        <em>{draft.zoom.toFixed(2)}×</em>
      </label>
      <label className="nle-framing-row">
        <span>Offset X</span>
        <input
          type="range" min={-1} max={1} step={0.02} value={draft.offset_x}
          onChange={(e) => setDraft({ ...draft, offset_x: Number(e.target.value) })}
          onPointerUp={() => commit({})}
          onKeyUp={() => commit({})}
          aria-label="Horizontal offset"
        />
        <em>{draft.offset_x.toFixed(2)}</em>
      </label>
      <label className="nle-framing-row">
        <span>Offset Y</span>
        <input
          type="range" min={-1} max={1} step={0.02} value={draft.offset_y}
          onChange={(e) => setDraft({ ...draft, offset_y: Number(e.target.value) })}
          onPointerUp={() => commit({})}
          onKeyUp={() => commit({})}
          aria-label="Vertical offset"
        />
        <em>{draft.offset_y.toFixed(2)}</em>
      </label>
      <button type="button" className="nle-small-btn" onClick={() => { setDraft({ mode: 'fill', zoom: 1, offset_x: 0, offset_y: 0 }); onCommit({ mode: 'fill', zoom: 1, offset_x: 0, offset_y: 0 }) }}>
        Reset framing
      </button>
      <p className="nle-hint">Framing is stored per aspect version ({framing.mode === 'fill' ? 'crop to fill' : 'letterbox fit'}).</p>
    </div>
  )
}

export default function PreviewStage({
  projectId,
  assets,
  doc,
  time,
  playing,
  playbackRate = 1,
  onPlaybackRateChange,
  onSeek,
  onTogglePlay,
  onFramingCommit,
  previewQuality = 'proxy-auto',
}: {
  projectId: string
  assets: MediaAsset[]
  doc: PlanDoc
  time: number
  playing: boolean
  playbackRate?: number
  onPlaybackRateChange?: (rate: number) => void
  onSeek: (t: number) => void
  onTogglePlay: () => void
  onFramingCommit: (patch: Partial<Framing>) => void
  previewQuality?: string
}) {
  const duration = Math.max(timelineDuration(doc), 0.1)
  const { areaRef, size } = useStageSize(doc.aspect)
  const stageRef = useRef<HTMLDivElement | null>(null)
  const [masterVol, setMasterVol] = useState(() => {
    try {
      const raw = window.localStorage.getItem('studio.editor.volume')
      return raw ? Math.max(0, Math.min(1, Number(raw))) : 0.8
    } catch {
      return 0.8
    }
  })
  const [framingOpen, setFramingOpen] = useState(false)
  const [muted, setMuted] = useState(false)
  const [showGuides, setShowGuides] = useState(false)
  const [viewMode, setViewMode] = useState<'fit' | '100'>('fit')
  const effectiveVol = muted ? 0 : masterVol
  const fps = doc.fps || 30
  const stepFrame = (dir: -1 | 1) => onSeek(Math.max(0, Math.min(duration, time + dir / fps)))
  const snapshot = () => {
    const v = document.querySelector('.nle-stage video') as HTMLVideoElement | null
    if (!v || !v.videoWidth) return
    const canvas = document.createElement('canvas')
    canvas.width = v.videoWidth
    canvas.height = v.videoHeight
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    try {
      ctx.drawImage(v, 0, 0, canvas.width, canvas.height)
      canvas.toBlob((blob) => {
        if (!blob) return
        const url = URL.createObjectURL(blob)
        const a = document.createElement('a')
        a.href = url
        a.download = `snapshot_${Math.round(time * 100) / 100}.png`
        a.click()
        setTimeout(() => URL.revokeObjectURL(url), 1000)
      }, 'image/png')
    } catch { /* video not ready */ }
  }
  const displaySize = viewMode === '100' ? { w: doc.width, h: doc.height } : size
  const scale = displaySize.w / doc.width

  useEffect(() => {
    try {
      window.localStorage.setItem('studio.editor.volume', String(masterVol))
    } catch {
      /* ignore */
    }
  }, [masterVol])

  const tracks = useMemo(() => doc.tracks, [doc.tracks])

  const assetsById = useMemo(() => {
    const map = new Map<string, MediaAsset>()
    for (const a of assets) map.set(a.id, a)
    return map
  }, [assets])

  const [proxyStatus, setProxyStatus] = useState<Record<string, ProxyStatus>>({})
  const proxyStatusRef = useRef(proxyStatus)
  useEffect(() => {
    proxyStatusRef.current = proxyStatus
  }, [proxyStatus])

  const proxyAssetIds = useMemo(() => {
    const ids = new Set<string>()
    for (const trk of doc.tracks) {
      if (trk.kind !== 'video' && trk.kind !== 'overlay') continue
      for (const c of trk.clips) {
        if (c.kind === 'media') {
          const aid = (c as MediaClip).asset_id
          if (needsBrowserProxy(assetsById.get(aid), previewQuality)) ids.add(aid)
        }
      }
    }
    return [...ids]
  }, [doc.tracks, assetsById, previewQuality])

  const proxyKey = proxyAssetIds.join(',')

  useEffect(() => {
    if (!proxyKey) return
    let alive = true
    const ids = proxyKey.split(',')
    const tick = async () => {
      for (const aid of ids) {
        const cur = proxyStatusRef.current[aid]
        if (cur && (cur.state === 'ready' || cur.state === 'failed' || cur.state === 'not_needed')) continue
        try {
          const st = await api.mediaProxyStatus(projectId, aid)
          if (!alive) return
          setProxyStatus((prev) => {
            const old = prev[aid]
            if (old && old.state === st.state && old.progress === st.progress && old.error === st.error) {
              return prev
            }
            return { ...prev, [aid]: st }
          })
        } catch {
          /* retry on the next tick */
        }
      }
    }
    void tick()
    const t = window.setInterval(() => void tick(), 1000)
    return () => {
      alive = false
      window.clearInterval(t)
    }
  }, [projectId, proxyKey])

  const pendingProxyId = proxyAssetIds.find((aid) => proxyStatus[aid]?.state !== 'ready') ?? null
  const pendingProxy = pendingProxyId ? proxyStatus[pendingProxyId] : null
  const proxyFailed = pendingProxy?.state === 'failed'
  const proxyCancelled = pendingProxy?.state === 'cancelled'
  const previewBlocked = pendingProxyId !== null
  const [proxyActionBusy, setProxyActionBusy] = useState(false)
  const cancelPreviewProxy = async () => {
    if (!pendingProxyId || proxyActionBusy) return
    setProxyActionBusy(true)
    try {
      const res = await api.cancelProxy(projectId, pendingProxyId)
      if (res.status) setProxyStatus((prev) => ({ ...prev, [pendingProxyId]: res.status as ProxyStatus }))
    } catch { /* polling will reconcile */ }
    finally { setProxyActionBusy(false) }
  }
  const retryPreviewProxy = async () => {
    if (!pendingProxyId || proxyActionBusy) return
    setProxyActionBusy(true)
    try {
      const st = await api.retryProxy(projectId, pendingProxyId)
      setProxyStatus((prev) => ({ ...prev, [pendingProxyId]: st }))
    } catch { /* polling will reconcile */ }
    finally { setProxyActionBusy(false) }
  }

  let missingActive: MediaAsset | null = null
  for (const trk of displayVideoTracks(tracks)) {
    if (trk.hidden) continue
    const c = activeClip(trk, time)
    if (c && c.kind === 'media') {
      const a = assetsById.get((c as MediaClip).asset_id)
      if (a?.missing) {
        missingActive = a
        break
      }
    }
  }
  const playbackBlocked = previewBlocked || missingActive !== null

  // Never play audio over a black frame while a preview is still being
  // prepared or its original is missing: stop playback and explain why.
  useEffect(() => {
    if (playbackBlocked && playing) onTogglePlay()
  }, [playbackBlocked, playing, onTogglePlay])

  const anySolo = tracks.some((t) => !!t.solo && !t.hidden && !t.muted)
  const audible = (t: Track) => !t.muted && (!anySolo || !!t.solo)
  const cameraAudible = tracks.some(
    (t) => t.kind === 'audio_camera' && audible(t) && !t.hidden && activeClip(t, time) !== null,
  )

  const cuts = useMemo(() => cutPoints(doc), [doc])
  const jump = (dir: -1 | 1) => {
    const eps = 0.05
    if (dir < 0) {
      const prev = [...cuts].reverse().find((c) => c < time - eps)
      onSeek(prev ?? 0)
    } else {
      const next = cuts.find((c) => c > time + eps)
      onSeek(next ?? duration)
    }
  }

  const toggleFullscreen = () => {
    const el = areaRef.current
    if (!el) return
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {})
    } else {
      el.requestFullscreen().catch(() => {})
    }
  }

  const activeTitles: { clip: TitleClip; track: Track }[] = []
  for (const trk of tracks) {
    if (trk.kind !== 'title' || trk.hidden) continue
    for (const c of trk.clips) {
      if (c.kind === 'title' && time >= c.timeline_start_s && time < c.timeline_start_s + c.duration_s) {
        activeTitles.push({ clip: c, track: trk })
      }
    }
  }

  return (
    <div className="nle-preview">
      <div className={`nle-stage-area${viewMode === '100' ? ' zoom-100' : ''}`} ref={areaRef}>
        <div
          className="nle-stage"
          ref={stageRef}
          style={{ width: displaySize.w, height: displaySize.h, background: doc.background.value }}
          data-aspect={doc.aspect}
        >
          {displaySize.w > 0 &&
            displayVideoTracks(tracks).map((trk) => {
              if (trk.hidden) return null
              const c = activeClip(trk, time)
              const clip = c && c.kind === 'media' ? (c as MediaClip) : null
              let src: string | undefined
              const asset = clip ? assetsById.get(clip.asset_id) : undefined
              if (clip) {
                if (needsBrowserProxy(asset, previewQuality)) {
                  src = proxyStatus[clip.asset_id]?.state === 'ready'
                    ? api.mediaProxyUrl(projectId, clip.asset_id)
                    : undefined
                } else {
                  src = api.mediaStreamUrl(projectId, clip.asset_id)
                }
              }
              return (
                <LayerVideo
                  key={`${trk.id}:${asset?.managed_path || ''}:${asset?.missing ? 'missing' : 'ok'}:${src ? 'src' : 'nosrc'}`}
                  src={src}
                  clip={clip}
                  time={time}
                  playing={playing}
                  framing={doc.framing}
                  scale={scale}
                  opacity={trk.opacity}
                  playbackRate={playbackRate}
                />
              )
            })}
          {activeTitles.map(({ clip, track }) => {
            const st = clip.style
            const opacity =
              track.opacity *
              fadeFactor(clip.timeline_start_s, clip.duration_s, time, clip.fade_in_s, clip.fade_out_s)
            const align = st.align || 'center'
            const pos: React.CSSProperties =
              st.position === 'top'
                ? { top: '9%' }
                : st.position === 'bottom'
                  ? { bottom: '11%' }
                  : { top: '50%', transform: 'translateY(-50%)' }
            if (align === 'left') {
              pos.left = '6%'
              if (st.position === 'center') pos.top = '50%'
            } else if (align === 'right') {
              pos.right = '6%'
            } else {
              pos.left = '50%'
              if (st.position === 'center') pos.transform = 'translate(-50%, -50%)'
            }
            return (
              <div
                key={clip.id}
                className="nle-title-overlay"
                style={{
                  ...pos,
                  fontSize: `${Math.max(8, st.size_px * scale)}px`,
                  color: st.color,
                  background: hexToRgba(st.background, st.background_opacity),
                  fontWeight: st.bold ? 800 : 500,
                  opacity: st.animation === 'none' ? 1 : opacity,
                  textAlign: align,
                  fontFamily: st.font === 'serif' ? 'Georgia, serif' : st.font === 'mono' ? 'Consolas, monospace' : 'inherit',
                }}
              >
                {clip.text}
              </div>
            )
          })}
          {showGuides && (
            <div className="nle-safe-guides" aria-hidden="true">
              <div className="nle-safe-box" />
              <div className="nle-guide-v" />
              <div className="nle-guide-h" />
            </div>
          )}
          {displaySize.w === 0 && null}
        </div>
        {missingActive ? (
          <div className="nle-prep-overlay" role="status" aria-live="polite">
            <span className="nle-job-ico bad" aria-hidden="true">!</span>
            <strong>Original media is missing</strong>
            <span className="nle-prep-sub">Registered location: {missingActive.managed_path}</span>
            <span className="nle-prep-hint">Use Relink Media in the Media panel to restore playback and rendering.</span>
          </div>
        ) : previewBlocked ? (
          <div className="nle-prep-overlay" role="status" aria-live="polite">
            {proxyFailed ? (
              <span className="nle-job-ico bad" aria-hidden="true">!</span>
            ) : (
              <span className="nle-spinner" aria-hidden="true" />
            )}
            <strong>
              {proxyFailed || proxyCancelled ? 'Could not prepare video preview' : 'Preparing video preview...'}
            </strong>
            <span className="nle-prep-sub">
              {proxyFailed || proxyCancelled
                ? (pendingProxy?.error || 'The preview conversion was cancelled or failed.')
                : `Optimizing source clip once - ${Math.max(0, Math.min(100, pendingProxy?.progress ?? 0))}%`}
            </span>
            {!proxyFailed && !proxyCancelled && (
              <div className="nle-prep-bar" aria-hidden="true">
                <i style={{ width: `${Math.max(2, Math.min(100, pendingProxy?.progress ?? 0))}%` }} />
              </div>
            )}
            <div className="row" style={{ gap: 6, marginTop: 6 }}>
              {!proxyFailed && !proxyCancelled ? (
                <button type="button" className="secondary btn-xs" disabled={proxyActionBusy} onClick={() => void cancelPreviewProxy()}>
                  Cancel preparation
                </button>
              ) : (
                <button type="button" className="secondary btn-xs" disabled={proxyActionBusy} onClick={() => void retryPreviewProxy()}>
                  Retry preview
                </button>
              )}
            </div>
            {!proxyFailed && !proxyCancelled && (
              <span className="nle-prep-hint">Playback unlocks automatically when this finishes.</span>
            )}
          </div>
        ) : null}
        {framingOpen && (
          <FramingControls
            framing={doc.framing}
            onCommit={onFramingCommit}
            onClose={() => setFramingOpen(false)}
          />
        )}
      </div>

      {tracks
        .filter((t) => !t.hidden)
        .map((trk) => {
          if (trk.kind === 'audio_camera') {
            const c = activeClip(trk, time)
            const clip = c && c.kind === 'audio' ? (c as AudioClip) : null
            const fade = clip
              ? fadeFactor(clip.timeline_start_s, clip.duration_s, time, clip.fade_in_s, clip.fade_out_s)
              : 1
            return (
              <LayerAudio
                key={`a-${trk.id}`}
                src={clip ? api.mediaStreamUrl(projectId, clip.asset_id) : undefined}
                clipStart={clip?.timeline_start_s ?? 0}
                inS={clip?.in_s ?? 0}
                time={time}
                playing={playing && audible(trk)}
                volume={!audible(trk) || !clip ? 0 : trk.volume * clip.volume * fade * effectiveVol}
                playbackRate={playbackRate}
                speed={clip?.speed || 1}
              />
            )
          }
          if (trk.kind === 'audio_music') {
            const c = activeClip(trk, time)
            const clip = c && c.kind === 'music' ? (c as MusicClip) : null
            const fade = clip
              ? fadeFactor(clip.timeline_start_s, clip.duration_s, time, clip.fade_in_s, clip.fade_out_s)
              : 1
            const duck = trk.duck && cameraAudible ? 0.35 : 1
            return (
              <LayerAudio
                key={`m-${trk.id}`}
                src={clip ? api.musicStreamUrl(projectId, clip.file) : undefined}
                clipStart={clip?.timeline_start_s ?? 0}
                inS={clip?.in_s ?? 0}
                time={time}
                playing={playing && audible(trk)}
                volume={!audible(trk) || !clip ? 0 : trk.volume * clip.volume * fade * duck * effectiveVol}
                playbackRate={playbackRate}
                speed={clip?.speed || 1}
              />
            )
          }
          return null
        })}

      <div className="nle-transport">
        <input
          className="nle-progress"
          type="range"
          min={0}
          max={duration}
          step={0.01}
          value={Math.min(time, duration)}
          onChange={(e) => onSeek(Number(e.target.value))}
          aria-label="Seek"
          style={{ ['--pct' as string]: `${Math.min(100, (time / duration) * 100)}%` }}
        />
        <div className="nle-transport-row">
          <span className="nle-time" aria-label="Playback time">
            {fmtClock(time)} <span className="nle-muted">/ {fmtClock(duration)}</span>
          </span>
          <div className="nle-transport-center">
            <button type="button" className="nle-icon-btn" onClick={() => onSeek(0)} aria-label="Go to start" title="Start"><svg viewBox="0 0 20 20" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M4 4h2v12H4zM6 10l9-6v12z" /></svg></button>
            <button type="button" className="nle-icon-btn" onClick={() => stepFrame(-1)} aria-label="Previous frame" title="Previous frame"><svg viewBox="0 0 20 20" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M5 4h2v12H5zM15 4v12L8 10z" /></svg></button>
            <button type="button" className="nle-icon-btn" onClick={() => jump(-1)} aria-label="Previous cut" title="Previous cut">
              <svg viewBox="0 0 20 20" width="18" height="18" fill="currentColor" aria-hidden="true"><path d="M4 4h2v12H4zM16 4v12l-9-6z" /></svg>
            </button>
            <button
              type="button"
              className="nle-play-btn"
              onClick={onTogglePlay}
              disabled={playbackBlocked}
              aria-label={missingActive ? 'Original media missing' : previewBlocked ? 'Preparing video preview' : playing ? 'Pause' : 'Play'}
              title={missingActive ? 'Original media missing — relink it in the Media panel' : previewBlocked ? 'Preparing video preview…' : playing ? 'Pause (Space)' : 'Play (Space)'}
            >
              {playing ? (
                <svg viewBox="0 0 20 20" width="20" height="20" fill="currentColor" aria-hidden="true"><rect x="4.5" y="3.5" width="4" height="13" rx="1" /><rect x="11.5" y="3.5" width="4" height="13" rx="1" /></svg>
              ) : (
                <svg viewBox="0 0 20 20" width="20" height="20" fill="currentColor" aria-hidden="true"><path d="M6 3.6v12.8L16.4 10z" /></svg>
              )}
            </button>
            <button type="button" className="nle-icon-btn" onClick={() => jump(1)} aria-label="Next cut" title="Next cut">
              <svg viewBox="0 0 20 20" width="18" height="18" fill="currentColor" aria-hidden="true"><path d="M14 4h2v12h-2zM4 4v12l9-6z" /></svg>
            </button>
            <button type="button" className="nle-icon-btn" onClick={() => stepFrame(1)} aria-label="Next frame" title="Next frame"><svg viewBox="0 0 20 20" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M13 4h2v12h-2zM5 4v12l7-6z" /></svg></button>
            <button type="button" className="nle-icon-btn" onClick={() => onSeek(duration)} aria-label="Go to end" title="End"><svg viewBox="0 0 20 20" width="16" height="16" fill="currentColor" aria-hidden="true"><path d="M14 4h2v12h-2zM5 4v12l9-6z" /></svg></button>
          </div>
          <div className="nle-transport-right">
            <select className="nle-speed-select" aria-label="Playback speed" value={playbackRate} onChange={(e) => onPlaybackRateChange?.(Number(e.target.value))} title="Playback speed">
              {[0.5, 0.75, 1, 1.25, 1.5, 2].map((r) => <option key={r} value={r}>{r}x</option>)}
            </select>
            <button type="button" className={`nle-icon-btn ${viewMode === '100' ? 'active' : ''}`} onClick={() => setViewMode((v) => (v === 'fit' ? '100' : 'fit'))} title={viewMode === '100' ? 'Fit preview to panel' : 'View at 100% size'} aria-label="Toggle 100% preview view">{viewMode === '100' ? '100%' : 'Fit'}</button>
            <button type="button" className={`nle-icon-btn ${showGuides ? 'active' : ''}`} onClick={() => setShowGuides((v) => !v)} title="Safe margins and center guides" aria-label="Toggle safe-area guides">#</button>
            <button type="button" className="nle-icon-btn" onClick={snapshot} title="Snapshot current frame" aria-label="Snapshot current frame">S</button>
            <button type="button" className={`nle-icon-btn ${muted ? 'active' : ''}`} onClick={() => setMuted((v) => !v)} title={muted ? 'Unmute preview' : 'Mute preview'} aria-label={muted ? 'Unmute preview' : 'Mute preview'}>{muted ? 'M' : 'V'}</button>
            <button
              type="button"
              className={`nle-icon-btn ${framingOpen ? 'active' : ''}`}
              onClick={() => setFramingOpen((v) => !v)}
              title="Framing for this aspect version"
              aria-label="Framing controls"
            >
              <svg viewBox="0 0 20 20" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path d="M3 7V3h4M17 7V3h-4M3 13v4h4M17 13v4h-4" /></svg>
            </button>
            <svg viewBox="0 0 20 20" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true" className="nle-muted"><path d="M3 8v4h3l4 3V5L6 8H3z" /><path d="M13 7.5a3.5 3.5 0 0 1 0 5" /></svg>
            <input
              type="range"
              min={0}
              max={1}
              step={0.02}
              value={masterVol}
              onChange={(e) => setMasterVol(Number(e.target.value))}
              aria-label="Preview volume"
              className="nle-volume"
            />
            <button type="button" className="nle-icon-btn" onClick={toggleFullscreen} aria-label="Fullscreen preview" title="Fullscreen">
              <svg viewBox="0 0 20 20" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path d="M3 7V3h4M17 7V3h-4M3 13v4h4M17 13v4h-4" /></svg>
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}

function displayVideoTracks(tracks: Track[]): Track[] {
  return [...tracks]
    .filter((t) => t.kind === 'video' || t.kind === 'overlay')
    .sort((a, b) => (a.kind === b.kind ? 0 : a.kind === 'video' ? -1 : 1))
}

export function fmtClock(t: number): string {
  const total = Math.max(0, Math.floor(t))
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = total % 60
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${pad(h)}:${pad(m)}:${pad(s)}`
}
