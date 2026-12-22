import { useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../api'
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

const proxyFailed = new Set<string>()

function fadeFactor(start: number, dur: number, t: number, fadeIn = 0, fadeOut = 0): number {
  let f = 1
  if (fadeIn > 0) f = Math.min(f, Math.max(0, (t - start) / fadeIn))
  if (fadeOut > 0) f = Math.min(f, Math.max(0, (start + dur - t) / fadeOut))
  return Math.max(0, Math.min(1, f))
}

function useStageSize(aspect: Aspect) {
  const areaRef = useRef<HTMLDivElement | null>(null)
  const [size, setSize] = useState({ w: 480, h: 270 })
  const ar = aspect === '9:16' ? 9 / 16 : 16 / 9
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
  projectId,
  clip,
  time,
  playing,
  framing,
  scale,
  opacity,
}: {
  projectId: string
  clip: MediaClip | null
  time: number
  playing: boolean
  framing: Framing
  scale: number
  opacity: number
}) {
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const timeRef = useRef(time)
  timeRef.current = time
  const [useProxy, setUseProxy] = useState(true)

  useEffect(() => {
    if (!clip) return
    setUseProxy(!proxyFailed.has(clip.asset_id))
  }, [clip?.asset_id]) // eslint-disable-line react-hooks/exhaustive-deps

  const src = clip
    ? useProxy
      ? api.mediaProxyUrl(projectId, clip.asset_id)
      : api.mediaStreamUrl(projectId, clip.asset_id)
    : undefined

  useEffect(() => {
    const v = videoRef.current
    if (!v || !clip) return
    const target = clip.in_s + (timeRef.current - clip.timeline_start_s)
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
  }, [time, clip?.id]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const v = videoRef.current
    if (!v || !clip) return
    if (playing) {
      v.play().catch(() => {})
    } else {
      v.pause()
    }
  }, [playing, clip?.id, src])

  useEffect(() => {
    return () => {
      const v = videoRef.current
      if (v) v.pause()
    }
  }, [src])

  const filters: string[] = []
  let vignette = false
  if (clip) {
    for (const fx of clip.effects) {
      const val = effectValue(fx)
      if (fx.type === 'brightness') filters.push(`brightness(${Math.max(0, 1 + val)})`)
      else if (fx.type === 'contrast') filters.push(`contrast(${val})`)
      else if (fx.type === 'saturation') filters.push(`saturate(${val})`)
      else if (fx.type === 'grayscale') filters.push('grayscale(1)')
      else if (fx.type === 'blur') filters.push(`blur(${Math.max(0, val * scale)}px)`)
      else if (fx.type === 'vignette') vignette = true
    }
  }
  const alpha = clip ? clip.opacity * opacity : 0

  return (
    <div
      className="nle-layer-video"
      style={{
        opacity: clip ? alpha : 0,
        transform: `translate(${framing.offset_x * 50}%, ${framing.offset_y * 50}%) scale(${framing.zoom})`,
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
          if (!v || !clip) return
          const target = clip.in_s + (timeRef.current - clip.timeline_start_s)
          const maxT = Number.isFinite(v.duration) && v.duration > 0 ? v.duration - 0.02 : target
          try {
            v.currentTime = Math.max(0, Math.min(target, maxT))
          } catch {
            /* ignore */
          }
          if (playing) v.play().catch(() => {})
        }}
        onError={() => {
          if (clip && useProxy) {
            proxyFailed.add(clip.asset_id)
            setUseProxy(false)
          }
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
}: {
  src: string | undefined
  clipStart: number
  inS: number
  time: number
  playing: boolean
  volume: number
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
    const target = inS + (timeRef.current - clipStart)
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
    if (playing && hasClip) a.play().catch(() => {})
    else a.pause()
  }, [playing, src, hasClip])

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
        const target = inS + (timeRef.current - clipStart)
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
  doc,
  time,
  playing,
  onSeek,
  onTogglePlay,
  onFramingCommit,
}: {
  projectId: string
  doc: PlanDoc
  time: number
  playing: boolean
  onSeek: (t: number) => void
  onTogglePlay: () => void
  onFramingCommit: (patch: Partial<Framing>) => void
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
  const scale = size.w / doc.width

  useEffect(() => {
    try {
      window.localStorage.setItem('studio.editor.volume', String(masterVol))
    } catch {
      /* ignore */
    }
  }, [masterVol])

  const tracks = useMemo(() => doc.tracks, [doc.tracks])

  const cameraAudible = tracks.some(
    (t) => t.kind === 'audio_camera' && !t.muted && !t.hidden && activeClip(t, time) !== null,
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
      <div className="nle-stage-area" ref={areaRef}>
        <div
          className="nle-stage"
          ref={stageRef}
          style={{ width: size.w, height: size.h, background: doc.background.value }}
          data-aspect={doc.aspect}
        >
          {size.w > 0 &&
            displayVideoTracks(tracks).map((trk) => {
              if (trk.hidden) return null
              const c = activeClip(trk, time)
              const clip = c && c.kind === 'media' ? (c as MediaClip) : null
              return (
                <LayerVideo
                  key={trk.id}
                  projectId={projectId}
                  clip={clip}
                  time={time}
                  playing={playing}
                  framing={doc.framing}
                  scale={scale}
                  opacity={trk.opacity}
                />
              )
            })}
          {activeTitles.map(({ clip, track }) => {
            const st = clip.style
            const opacity =
              track.opacity *
              fadeFactor(clip.timeline_start_s, clip.duration_s, time, clip.fade_in_s, clip.fade_out_s)
            const pos: React.CSSProperties =
              st.position === 'top'
                ? { top: '9%' }
                : st.position === 'bottom'
                  ? { bottom: '11%' }
                  : { top: '50%', transform: 'translate(-50%, -50%)' }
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
                  opacity,
                }}
              >
                {clip.text}
              </div>
            )
          })}
          {size.w === 0 && null}
        </div>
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
                playing={playing && !trk.muted}
                volume={trk.muted || !clip ? 0 : trk.volume * clip.volume * fade * masterVol}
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
                playing={playing && !trk.muted}
                volume={trk.muted || !clip ? 0 : trk.volume * clip.volume * fade * duck * masterVol}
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
            <button type="button" className="nle-icon-btn" onClick={() => jump(-1)} aria-label="Previous cut" title="Previous cut">
              <svg viewBox="0 0 20 20" width="18" height="18" fill="currentColor" aria-hidden="true"><path d="M4 4h2v12H4zM16 4v12l-9-6z" /></svg>
            </button>
            <button type="button" className="nle-play-btn" onClick={onTogglePlay} aria-label={playing ? 'Pause' : 'Play'} title={playing ? 'Pause (Space)' : 'Play (Space)'}>
              {playing ? (
                <svg viewBox="0 0 20 20" width="20" height="20" fill="currentColor" aria-hidden="true"><rect x="4.5" y="3.5" width="4" height="13" rx="1" /><rect x="11.5" y="3.5" width="4" height="13" rx="1" /></svg>
              ) : (
                <svg viewBox="0 0 20 20" width="20" height="20" fill="currentColor" aria-hidden="true"><path d="M6 3.6v12.8L16.4 10z" /></svg>
              )}
            </button>
            <button type="button" className="nle-icon-btn" onClick={() => jump(1)} aria-label="Next cut" title="Next cut">
              <svg viewBox="0 0 20 20" width="18" height="18" fill="currentColor" aria-hidden="true"><path d="M14 4h2v12h-2zM4 4v12l9-6z" /></svg>
            </button>
          </div>
          <div className="nle-transport-right">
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
