import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api } from '../api'
import { Filmstrip, Waveform } from './MediaBits'
import type {
  Clip,
  MediaClip,
  PlanDoc,
  Track,
  TrackKind,
} from './types'
import {
  MIN_CLIP,
  MIN_TITLE,
  clone,
  compatibleTrack,
  displayTracks,
  findClip,
  fmtTime,
  linkedClips,
  newId,
  resolveStart,
  round3,
  snapCandidates,
  snapTime,
  sourceDuration,
  timelineDuration,
  trackDisplayName,
  trackLabel,
} from './types'

interface ClipOverride {
  trackId?: string
  timeline_start_s: number
  duration_s: number
  in_s: number
}

interface Entry {
  trackId: string
  clip: Clip
  origStart: number
  origDur: number
  origIn: number
  srcDur: number | null
}

interface DragState {
  kind: 'move' | 'trim'
  clipId: string
  edge?: 'left' | 'right'
  startX: number
  startY: number
  entries: Entry[]
  changed: boolean
  label: string
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v))
}

function rulerStep(pxPerSec: number): number {
  const steps = [0.5, 1, 2, 5, 10, 15, 30, 60, 120, 300]
  return steps.find((s) => s * pxPerSec >= 78) ?? 600
}

interface TimelineProps {
  projectId: string
  doc: PlanDoc
  time: number
  playing: boolean
  selectedClipId: string | null
  assetDur: Record<string, number>
  musicDur: Record<string, number>
  canUndo: boolean
  canRedo: boolean
  onSeek: (t: number) => void
  onSelectClip: (clipId: string | null) => void
  onCommit: (next: PlanDoc, label: string) => void
  onUndo: () => void
  onRedo: () => void
  onSplit: () => void
  onDuplicate: () => void
  onDeleteClip: () => void
  onAddTitle: () => void
  onAddTrack: (kind: TrackKind) => void
  onRemoveTrack: (trackId: string) => void
  onToggleTrack: (trackId: string, field: 'hidden' | 'muted' | 'duck') => void
  onTrackVolume: (trackId: string, volume: number) => void
  onDropAsset: (assetId: string, trackId: string | null, t: number) => void
  onDropMusic: (file: string, trackId: string | null, t: number) => void
  onEditTitle: (clipId: string) => void
  onTrackPatch?: (trackId: string, patch: Partial<Track>, label?: string) => void
  onMoveTrack?: (trackId: string, dir: -1 | 1) => void
  onRippleDelete?: (clipId: string) => void
  onCopyClip?: (clipId: string) => void
  onPasteClip?: () => void
  onDetachLink?: (clipId: string) => void
  onSetClipSpeed?: (clipId: string, speed: number) => void
  onSetClipVolume?: (clipId: string, volume: number) => void
  canPaste?: boolean
  onOpenPanel?: (panel: 'media' | 'audio' | 'titles' | 'transitions' | 'effects') => void
  initialZoom?: number
  defaultSnap?: boolean
}

function IconBtn({
  title,
  onClick,
  disabled,
  active,
  children,
  danger,
}: {
  title: string
  onClick: () => void
  disabled?: boolean
  active?: boolean
  danger?: boolean
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      className={`nle-icon-btn ${active ? 'active' : ''} ${danger ? 'danger' : ''}`}
      title={title}
      aria-label={title}
      onClick={onClick}
      disabled={disabled}
    >
      {children}
    </button>
  )
}

export default function Timeline(props: TimelineProps) {
  const {
    projectId,
    doc,
    time,
    playing,
    selectedClipId,
    assetDur,
    musicDur,
    canUndo,
    canRedo,
    onSeek,
    onSelectClip,
    onCommit,
    onUndo,
    onRedo,
    onSplit,
    onDuplicate,
    onDeleteClip,
    onAddTitle,
    onAddTrack,
    onRemoveTrack,
    onToggleTrack,
    onTrackVolume,
    onDropAsset,
    onDropMusic,
    onEditTitle,
    onTrackPatch,
    onMoveTrack,
    onRippleDelete,
    onCopyClip,
    onPasteClip,
    onDetachLink,
    onSetClipSpeed,
    onSetClipVolume,
    canPaste,
    onOpenPanel,
    initialZoom,
    defaultSnap,
  } = props

  const [pxPerSec, setPxPerSec] = useState(() => Math.max(6, Math.min(200, initialZoom || 32)))
  const [overrides, setOverrides] = useState<Record<string, ClipOverride>>({})
  const [snapLine, setSnapLine] = useState<number | null>(null)
  const [dragOverTrack, setDragOverTrack] = useState<string | null>(null)
  const [addTrackOpen, setAddTrackOpen] = useState(false)
  const [scrubbing, setScrubbing] = useState(false)
  const [snapEnabled, setSnapEnabled] = useState(defaultSnap !== false)
  const [contextMenu, setContextMenu] = useState<{ x: number; y: number; clipId: string } | null>(null)
  const [multiSelectedIds, setMultiSelectedIds] = useState<string[]>([])
  const snapEnabledRef = useRef(snapEnabled)
  snapEnabledRef.current = snapEnabled

  const scrollRef = useRef<HTMLDivElement | null>(null)
  const [viewport, setViewport] = useState({ left: 0, width: 1200 })
  const lanesRef = useRef<HTMLDivElement | null>(null)
  const laneEls = useRef<Map<string, HTMLDivElement>>(new Map())
  const dragRef = useRef<DragState | null>(null)
  const updateViewport = useCallback(() => {
    const el = scrollRef.current
    if (!el) return
    setViewport((prev) => (prev.left === el.scrollLeft && prev.width === el.clientWidth ? prev : { left: el.scrollLeft, width: el.clientWidth }))
  }, [])
  useEffect(() => {
    updateViewport()
    const el = scrollRef.current
    if (!el || typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', updateViewport)
      return () => window.removeEventListener('resize', updateViewport)
    }
    const ro = new ResizeObserver(updateViewport)
    ro.observe(el)
    return () => ro.disconnect()
  }, [updateViewport])
  const pxRef = useRef(pxPerSec)
  pxRef.current = pxPerSec
  const docRef = useRef(doc)
  docRef.current = doc
  const timeRef = useRef(time)
  timeRef.current = time
  const assetDurRef = useRef(assetDur)
  assetDurRef.current = assetDur
  const musicDurRef = useRef(musicDur)
  musicDurRef.current = musicDur
  const commitRef = useRef(onCommit)
  commitRef.current = onCommit

  const duration = timelineDuration(doc)
  const tracks = useMemo(() => displayTracks(doc), [doc])
  const laneWidth = Math.max(480, Math.round((Math.max(duration, 12) + 3) * pxPerSec))
  const visLeftS = Math.max(0, (viewport.left - 500) / pxPerSec)
  const visRightS = (viewport.left + viewport.width + 500) / pxPerSec
  const clipVisible = (c: { timeline_start_s: number; duration_s: number }) =>
    c.timeline_start_s + c.duration_s >= visLeftS && c.timeline_start_s <= visRightS
  const step = rulerStep(pxPerSec)
  const ticks: number[] = []
  for (let t = 0; t <= duration + step; t += step) ticks.push(round3(t))

  useEffect(() => {
    if (!playing) return
    const el = scrollRef.current
    if (!el) return
    const x = time * pxRef.current
    const left = el.scrollLeft
    const right = left + el.clientWidth
    if (x < left + 30 || x > right - 60) {
      el.scrollLeft = Math.max(0, x - el.clientWidth * 0.25)
    }
  }, [time, playing])

  const xToTime = useCallback((clientX: number): number => {
    const el = lanesRef.current
    if (!el) return 0
    const rect = el.getBoundingClientRect()
    const x = clientX - rect.left
    return Math.max(0, x / pxRef.current)
  }, [])

  const startScrub = (e: React.PointerEvent) => {
    if (e.button !== 0) return
    e.preventDefault()
    setScrubbing(true)
    onSeek(xToTime(e.clientX))
    const move = (ev: PointerEvent) => onSeek(xToTime(ev.clientX))
    const up = () => {
      setScrubbing(false)
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }

  const entriesFor = useCallback((d: PlanDoc, track: Track, clip: Clip): Entry[] => {
    const list: Entry[] = [
      {
        trackId: track.id,
        clip,
        origStart: clip.timeline_start_s,
        origDur: clip.duration_s,
        origIn: 'in_s' in clip ? (clip as MediaClip).in_s : 0,
        srcDur: sourceDuration(clip, assetDurRef.current, musicDurRef.current),
      },
    ]
    for (const l of linkedClips(d, clip)) {
      list.push({
        trackId: l.track.id,
        clip: l.clip,
        origStart: l.clip.timeline_start_s,
        origDur: l.clip.duration_s,
        origIn: 'in_s' in l.clip ? (l.clip as MediaClip).in_s : 0,
        srcDur: sourceDuration(l.clip, assetDurRef.current, musicDurRef.current),
      })
    }
    return list
  }, [])

  const neighborsOf = useCallback((d: PlanDoc, entries: Entry[]) => {
    const groupIds = new Set(entries.map((en) => en.clip.id))
    return entries.map((en) => {
      const trk = d.tracks.find((t) => t.id === en.trackId)
      const others = (trk?.clips ?? []).filter((c) => !groupIds.has(c.id))
      let prevEnd = 0
      let nextStart = Infinity
      for (const o of others) {
        const oEnd = o.timeline_start_s + o.duration_s
        if (oEnd <= en.origStart + 1e-6) prevEnd = Math.max(prevEnd, oEnd)
        else if (o.timeline_start_s >= en.origStart + en.origDur - 1e-6) {
          nextStart = Math.min(nextStart, o.timeline_start_s)
        }
      }
      return { prevEnd, nextStart }
    })
  }, [])

  const trackIdAtY = useCallback((clientY: number, kind: Clip['kind'], fallback: string): string => {
    const d = docRef.current
    for (const [tid, el] of laneEls.current) {
      if (!el) continue
      const r = el.getBoundingClientRect()
      if (clientY >= r.top && clientY <= r.bottom) {
        const trk = d.tracks.find((t) => t.id === tid)
        if (trk && !trk.locked && compatibleTrack(trk, kind)) return tid
        return fallback
      }
    }
    return fallback
  }, [])

  const applyOverridesAndCommit = (drag: DragState, ov: Record<string, ClipOverride>) => {
    const next = clone(docRef.current)
    let clearLinks = false
    for (const [id, o] of Object.entries(ov)) {
      if (!o.trackId) continue
      const ref = (() => {
        for (const t of next.tracks) {
          const c = t.clips.find((x) => x.id === id)
          if (c) return { track: t, clip: c }
        }
        return null
      })()
      const dest = next.tracks.find((t) => t.id === o.trackId)
      if (ref && dest && ref.track.id !== dest.id && ref.clip.kind === 'media' && dest.kind === 'overlay') {
        clearLinks = true
      }
    }
    if (clearLinks) {
      for (const id of Object.keys(ov)) {
        for (const t of next.tracks) {
          const c = t.clips.find((x) => x.id === id)
          if (c && 'link_group' in c) c.link_group = null
        }
      }
    }
    for (const [id, o] of Object.entries(ov)) {
      let found: { track: Track; clip: Clip } | null = null
      for (const t of next.tracks) {
        const c = t.clips.find((x) => x.id === id)
        if (c) {
          found = { track: t, clip: c }
          break
        }
      }
      if (!found) continue
      const { track, clip } = found
      if (o.trackId && o.trackId !== track.id) {
        const dest = next.tracks.find((t) => t.id === o.trackId)
        if (dest) {
          track.clips = track.clips.filter((c) => c.id !== id)
          clip.timeline_start_s = o.timeline_start_s
          clip.duration_s = o.duration_s
          if ('in_s' in clip) clip.in_s = o.in_s
          dest.clips.push(clip)
        }
      } else {
        clip.timeline_start_s = o.timeline_start_s
        clip.duration_s = o.duration_s
        if ('in_s' in clip) clip.in_s = o.in_s
      }
    }
    commitRef.current(next, drag.label)
  }

  const clipExists = useCallback((clipId: string): boolean => {
    const d = docRef.current
    return Boolean(d?.tracks.some((t) => t.clips.some((c) => c.id === clipId)))
  }, [])

  const selectClipWithModifiers = (clipId: string, e: { ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }) => {
    if (!e.ctrlKey && !e.metaKey && !e.shiftKey) {
      setMultiSelectedIds([clipId])
      onSelectClip(clipId)
      return
    }
    const valid = multiSelectedIds.filter(clipExists)
    if (valid.includes(clipId)) {
      const next = valid.filter((id) => id !== clipId)
      setMultiSelectedIds(next)
      if (next.length === 0) onSelectClip(null)
      else if (selectedClipId === clipId) onSelectClip(next[next.length - 1])
    } else {
      setMultiSelectedIds([...valid, clipId])
      onSelectClip(clipId)
    }
  }

  const groupSelected = useCallback(() => {
    const d = docRef.current
    if (!d) return
    const ids = new Set(multiSelectedIds.filter(clipExists))
    if (ids.size < 2) return
    const next = clone(d)
    const gid = newId('grp')
    for (const trk of next.tracks) {
      for (const c of trk.clips) {
        if (ids.has(c.id)) c.group_id = gid
      }
    }
    commitRef.current(next, `Group ${ids.size} clips`)
  }, [clipExists, multiSelectedIds])

  const ungroupSelected = useCallback(() => {
    const d = docRef.current
    if (!d) return
    const selected = new Set(multiSelectedIds)
    const groupIds = new Set<string>()
    let hasUngroup = false
    for (const trk of d.tracks) {
      for (const c of trk.clips) {
        if (selected.has(c.id) && c.group_id) {
          groupIds.add(c.group_id)
          hasUngroup = true
        }
      }
    }
    if (!hasUngroup) return
    const next = clone(d)
    let count = 0
    for (const trk of next.tracks) {
      for (const c of trk.clips) {
        if (selected.has(c.id) || (c.group_id && groupIds.has(c.group_id))) {
          if (c.group_id) count += 1
          c.group_id = null
        }
      }
    }
    if (count > 0) commitRef.current(next, `Ungroup ${count} clips`)
  }, [multiSelectedIds])

  useEffect(() => {
    const d = docRef.current
    const valid = new Set<string>()
    if (d) for (const trk of d.tracks) for (const c of trk.clips) valid.add(c.id)
    setMultiSelectedIds((prev) => {
      const cleaned = prev.filter((id) => valid.has(id))
      if (!selectedClipId) return prev.length ? [] : (cleaned.length === prev.length ? prev : cleaned)
      if (cleaned.includes(selectedClipId)) return cleaned.length === prev.length ? prev : cleaned
      return [selectedClipId]
    })
  }, [doc, selectedClipId])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) return
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'g') {
        e.preventDefault()
        if (e.shiftKey) ungroupSelected()
        else groupSelected()
      } else if (e.key === 'Escape') {
        setContextMenu(null)
        setAddTrackOpen(false)
        setMultiSelectedIds([])
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [groupSelected, ungroupSelected])

  const beginClipGesture = (
    e: React.PointerEvent,
    track: Track,
    clip: Clip,
    mode: 'move' | 'trim',
    edge?: 'left' | 'right',
  ) => {
    if (e.button !== 0 || e.ctrlKey || e.metaKey || e.shiftKey) {
      if (e.button === 0) selectClipWithModifiers(clip.id, e)
      return
    }
    e.stopPropagation()
    e.preventDefault()
    setMultiSelectedIds([clip.id])
    onSelectClip(clip.id)
    const d = docRef.current
    const entries = entriesFor(d, track, clip)
    const drag: DragState = {
      kind: mode,
      clipId: clip.id,
      edge,
      startX: e.clientX,
      startY: e.clientY,
      entries,
      changed: false,
      label:
        mode === 'move'
          ? 'Move clip'
          : clip.kind === 'title'
            ? `Trim title '${clip.text.slice(0, 24)}'`
            : edge === 'left'
              ? 'Trim clip start'
              : 'Trim clip end',
    }
    dragRef.current = drag
    latestOvRef.current = null

    const move = (ev: PointerEvent) => {
      const cur = dragRef.current
      if (!cur) return
      const dNow = docRef.current
      const px = pxRef.current
      const primary = cur.entries[0]
      const pClip = primary.clip
      const dxSec = (ev.clientX - cur.startX) / px
      const threshold = snapEnabledRef.current ? 8 / px : 0
      const groupIds = new Set(cur.entries.map((en) => en.clip.id))
      const cands = snapCandidates(dNow, groupIds, timeRef.current)
      const ov: Record<string, ClipOverride> = {}
      let snapAt: number | null = null
      let changed = false

      if (cur.kind === 'move') {
        const desired = primary.origStart + dxSec
        let newStart = desired
        const s = snapTime(desired, cands, threshold)
        if (s.snapped) {
          newStart = s.time
          snapAt = s.time
        } else {
          const eSnap = snapTime(desired + primary.origDur, cands, threshold)
          if (eSnap.snapped) {
            newStart = eSnap.time - primary.origDur
            snapAt = eSnap.time
          }
        }
        newStart = Math.max(0, newStart)
        const targetTrackId = trackIdAtY(ev.clientY, pClip.kind, primary.trackId)
        const targetTrack = dNow.tracks.find((t) => t.id === targetTrackId) ?? dNow.tracks[0]
        const exclTarget = new Set(
          cur.entries.filter((en) => en.trackId === targetTrack.id).map((en) => en.clip.id),
        )
        const resolved = resolveStart(targetTrack, exclTarget, newStart, primary.origDur)
        if (Math.abs(resolved - newStart) > 0.002) snapAt = null
        const delta = resolved - primary.origStart
        ov[pClip.id] = {
          trackId: targetTrack.id,
          timeline_start_s: round3(resolved),
          duration_s: primary.origDur,
          in_s: primary.origIn,
        }
        if (targetTrack.id !== primary.trackId || Math.abs(resolved - primary.origStart) > 0.002) changed = true
        for (const en of cur.entries.slice(1)) {
          const trk = dNow.tracks.find((t) => t.id === en.trackId)
          if (!trk) continue
          const desiredL = Math.max(0, en.origStart + delta)
          const exclL = new Set(cur.entries.filter((x) => x.trackId === en.trackId).map((x) => x.clip.id))
          const resL = resolveStart(trk, exclL, desiredL, en.origDur)
          ov[en.clip.id] = {
            timeline_start_s: round3(resL),
            duration_s: en.origDur,
            in_s: en.origIn,
          }
          if (Math.abs(resL - en.origStart) > 0.002) changed = true
        }
      } else if (cur.edge === 'left') {
        const nbrs = neighborsOf(dNow, cur.entries)
        const minDurFor = (c: Clip) => (c.kind === 'title' ? MIN_TITLE : MIN_CLIP)
        const mins: number[] = []
        const maxs: number[] = []
        cur.entries.forEach((en, i) => {
          const hasIn = 'in_s' in en.clip
          const lower = Math.max(
            -en.origStart,
            hasIn ? -en.origIn : -Infinity,
            nbrs[i].prevEnd - en.origStart,
          )
          mins.push(lower)
          maxs.push(en.origDur - minDurFor(en.clip))
        })
        const minDelta = Math.max(...mins)
        const maxDelta = Math.min(...maxs)
        let delta = clamp(dxSec, minDelta, maxDelta)
        const s = snapTime(primary.origStart + delta, cands, threshold)
        if (s.snapped) {
          const sd = clamp(s.time - primary.origStart, minDelta, maxDelta)
          if (Math.abs(primary.origStart + sd - s.time) < 0.003) {
            delta = sd
            snapAt = s.time
          }
        }
        for (const en of cur.entries) {
          const hasIn = 'in_s' in en.clip
          ov[en.clip.id] = {
            timeline_start_s: round3(en.origStart + delta),
            duration_s: round3(en.origDur - delta),
            in_s: hasIn ? round3(en.origIn + delta) : 0,
          }
          if (Math.abs(delta) > 0.002) changed = true
        }
      } else {
        const nbrs = neighborsOf(dNow, cur.entries)
        const minDurFor = (c: Clip) => (c.kind === 'title' ? MIN_TITLE : MIN_CLIP)
        let maxDelta = Infinity
        let minDelta = -Infinity
        cur.entries.forEach((en, i) => {
          const hasIn = 'in_s' in en.clip
          const end = en.origStart + en.origDur
          const nextLimit = Number.isFinite(nbrs[i].nextStart) ? nbrs[i].nextStart - end : Infinity
          const srcLimit = hasIn && en.srcDur != null ? en.srcDur - en.origIn - en.origDur : Infinity
          maxDelta = Math.min(maxDelta, nextLimit, srcLimit)
          minDelta = Math.max(minDelta, minDurFor(en.clip) - en.origDur)
        })
        let delta = clamp(dxSec, minDelta, maxDelta)
        const s = snapTime(primary.origStart + primary.origDur + delta, cands, threshold)
        if (s.snapped) {
          const sd = clamp(s.time - primary.origStart - primary.origDur, minDelta, maxDelta)
          if (Math.abs(primary.origStart + primary.origDur + sd - s.time) < 0.003) {
            delta = sd
            snapAt = s.time
          }
        }
        for (const en of cur.entries) {
          ov[en.clip.id] = {
            timeline_start_s: round3(en.origStart),
            duration_s: round3(en.origDur + delta),
            in_s: en.origIn,
          }
          if (Math.abs(delta) > 0.002) changed = true
        }
      }

      cur.changed = changed
      latestOvRef.current = ov
      setOverrides(ov)
      setSnapLine(snapAt)
    }

    const up = () => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      const cur = dragRef.current
      dragRef.current = null
      setSnapLine(null)
      setOverrides({})
      const finalOv = latestOvRef.current
      latestOvRef.current = null
      if (cur && cur.changed && finalOv) {
        applyOverridesAndCommit(cur, finalOv)
      }
    }

    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
  }
  const latestOvRef = useRef<Record<string, ClipOverride> | null>(null)

  // Simplified gesture commit: track latest overrides through a ref.
  useEffect(() => {
    return () => {
      dragRef.current = null
    }
  }, [])

  const displayStart = (clip: Clip): number => {
    const ov = overrides[clip.id]
    return ov ? ov.timeline_start_s : clip.timeline_start_s
  }
  const displayDur = (clip: Clip): number => {
    const ov = overrides[clip.id]
    return ov ? ov.duration_s : clip.duration_s
  }
  const displayIn = (clip: Clip): number => {
    const ov = overrides[clip.id]
    if (ov) return ov.in_s
    return 'in_s' in clip ? (clip as MediaClip).in_s : 0
  }

  const allClips = useMemo(() => {
    const map = new Map<string, Clip>()
    for (const t of doc.tracks) for (const c of t.clips) map.set(c.id, c)
    return map
  }, [doc])

  const renderClip = (track: Track, clip: Clip) => {
    const start = displayStart(clip)
    const dur = displayDur(clip)
    const inS = displayIn(clip)
    const left = Math.round(start * pxPerSec)
    const width = Math.max(10, Math.round(dur * pxPerSec))
    const selected = selectedClipId === clip.id || multiSelectedIds.includes(clip.id)
    const variant = clip.kind === 'media' ? (track.kind === 'overlay' ? 'overlay' : 'video') : clip.kind
    const cls = `nle-clip nle-clip-${variant} ${selected ? 'selected' : ''} ${clip.group_id ? 'grouped' : ''}`
    const style: React.CSSProperties = { left, width }
    const content = () => {
      if (clip.kind === 'title') {
        return (
          <>
            <span className="nle-clip-t">T</span>
            <span className="nle-clip-name">{clip.text}</span>
          </>
        )
      }
      if (clip.kind === 'music') {
        return (
          <>
            <Waveform url={api.musicWaveformUrl(projectId, clip.file)} inS={inS} durationS={dur} color="#43e08a" />
            <span className="nle-clip-name nle-clip-name-overlay">{clip.file}</span>
          </>
        )
      }
      if (clip.kind === 'audio') {
        return (
          <>
            <Waveform url={api.mediaWaveformUrl(projectId, clip.asset_id)} inS={inS} durationS={dur} color="#7cc4ff" />
            <span className="nle-clip-name nle-clip-name-overlay">{assetName(clip.asset_id) || 'Camera audio'}</span>
          </>
        )
      }
      const m = clip as MediaClip
      return (
        <>
          {width >= 46 && <Filmstrip projectId={projectId} assetId={m.asset_id} inS={inS} durationS={dur} />}
          <span className="nle-clip-name nle-clip-name-overlay">{m.name || assetName(m.asset_id) || 'Clip'}</span>
          {m.transition_in && <span className="nle-badge nle-badge-in" title={`Fade in ${m.transition_in.duration_s}s`}>◢</span>}
          {m.transition_out && <span className="nle-badge nle-badge-out" title={`Fade out ${m.transition_out.duration_s}s`}>◣</span>}
          {m.effects.length > 0 && <span className="nle-badge nle-badge-fx" title={`${m.effects.length} effect(s)`}>fx</span>}
          {(m as MediaClip).link_group && <span className="nle-badge nle-badge-link" title="Linked with camera audio">⛓</span>}
        </>
      )
    }
    return (
      <div
        key={clip.id}
        className={cls}
        style={style}
        data-clip-id={clip.id}
        data-group-id={clip.group_id || undefined}
        title={`${clipLabel(clip)} · ${fmtTime(start)} → ${fmtTime(start + dur)}`}
        onPointerDown={(e) => beginClipGesture(e, track, clip, 'move')}
        onContextMenu={(e) => {
          e.preventDefault()
          e.stopPropagation()
          if (!multiSelectedIds.includes(clip.id)) {
            setMultiSelectedIds([clip.id])
            onSelectClip(clip.id)
          } else if (selectedClipId !== clip.id) {
            onSelectClip(clip.id)
          }
          setContextMenu({ x: e.clientX, y: e.clientY, clipId: clip.id })
        }}
        onDoubleClick={(e) => {
          if (clip.kind === 'title') {
            e.stopPropagation()
            onEditTitle(clip.id)
          }
        }}
      >
        <span
          className="nle-handle nle-handle-l"
          title="Trim start"
          onPointerDown={(e) => beginClipGesture(e, track, clip, 'trim', 'left')}
        />
        {content()}
        {clip.group_id && <span className="nle-badge nle-badge-group" title="Grouped clip (Ctrl+G group / Ctrl+Shift+G ungroup)">G</span>}
        <span
          className="nle-handle nle-handle-r"
          title="Trim end"
          onPointerDown={(e) => beginClipGesture(e, track, clip, 'trim', 'right')}
        />
      </div>
    )
  }

  const assetName = (assetId: string): string => {
    for (const c of allClips.values()) {
      if (c.kind === 'media' && c.asset_id === assetId && c.name) return c.name
    }
    return ''
  }
  const clipLabel = (c: Clip): string => {
    if (c.kind === 'title') return `Title: ${c.text}`
    if (c.kind === 'music') return `Music: ${c.file}`
    if (c.kind === 'audio') return `Audio: ${assetName(c.asset_id) || c.asset_id}`
    return c.name || `Clip: ${c.asset_id}`
  }

  const fitZoom = () => {
    const w = scrollRef.current?.clientWidth ?? 800
    const d = Math.max(timelineDuration(docRef.current), 1)
    setPxPerSec(clamp((w - 28) / d, 6, 200))
  }

  const handleLaneDrop = (e: React.DragEvent, track: Track) => {
    e.preventDefault()
    setDragOverTrack(null)
    const assetId = e.dataTransfer.getData('application/x-asset')
    const musicFile = e.dataTransfer.getData('application/x-music')
    const px = pxRef.current
    let t = xToTime(e.clientX)
    const s = snapTime(t, snapCandidates(docRef.current, new Set(), timeRef.current), snapEnabledRef.current ? 8 / px : 0)
    t = Math.max(0, s.snapped ? s.time : round3(t))
    if (assetId) onDropAsset(assetId, compatibleTrack(track, 'media') ? track.id : null, t)
    if (musicFile) onDropMusic(musicFile, compatibleTrack(track, 'music') ? track.id : null, t)
  }

  const canSplit = (() => {
    if (!selectedClipId) return false
    for (const t of doc.tracks) {
      const c = t.clips.find((x) => x.id === selectedClipId)
      if (c && time > c.timeline_start_s + 0.15 && time < c.timeline_start_s + c.duration_s - 0.15) return true
    }
    return false
  })()

  return (
    <div className="nle-tl">
      <div className="nle-tl-toolbar">
        <IconBtn title="Undo (Ctrl+Z)" onClick={onUndo} disabled={!canUndo}>
          <svg viewBox="0 0 20 20" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><path d="M7.5 5 4 8.5 7.5 12" strokeLinecap="round" strokeLinejoin="round" /><path d="M4.5 8.5h7a4 4 0 0 1 0 8H9" strokeLinecap="round" /></svg>
        </IconBtn>
        <IconBtn title="Redo (Ctrl+Shift+Z)" onClick={onRedo} disabled={!canRedo}>
          <svg viewBox="0 0 20 20" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><path d="M12.5 5 16 8.5 12.5 12" strokeLinecap="round" strokeLinejoin="round" /><path d="M15.5 8.5h-7a4 4 0 0 0 0 8H11" strokeLinecap="round" /></svg>
        </IconBtn>
        <span className="nle-tl-sep" />
        <IconBtn title="Split at playhead (Ctrl+B)" onClick={onSplit} disabled={!canSplit}>
          <svg viewBox="0 0 20 20" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><circle cx="5.5" cy="5.5" r="2.2" /><circle cx="5.5" cy="14.5" r="2.2" /><path d="M7.3 6.9 17 15M7.3 13.1 17 5" strokeLinecap="round" /></svg>
        </IconBtn>
        <IconBtn title="Duplicate clip (Ctrl+D)" onClick={onDuplicate} disabled={!selectedClipId}>
          <svg viewBox="0 0 20 20" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><rect x="7" y="7" width="9" height="9" rx="1.6" /><path d="M13 7V5.5A1.5 1.5 0 0 0 11.5 4h-6A1.5 1.5 0 0 0 4 5.5v6A1.5 1.5 0 0 0 5.5 13H7" /></svg>
        </IconBtn>
        <IconBtn title="Delete clip (Del)" onClick={onDeleteClip} disabled={!selectedClipId} danger>
          <svg viewBox="0 0 20 20" width="17" height="17" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true"><path d="M4 6h12M8 6V4h4v2M6 6l.7 10h6.6L14 6M8.5 9v4M11.5 9v4" strokeLinecap="round" strokeLinejoin="round" /></svg>
        </IconBtn>
        <button
          type="button"
          className="nle-tl-text-btn"
          onClick={groupSelected}
          disabled={multiSelectedIds.filter(clipExists).length < 2}
          title="Group selected clips (Ctrl+G). Ctrl/Shift-click clips to multi-select."
        >
          Group
        </button>
        <button
          type="button"
          className="nle-tl-text-btn"
          onClick={ungroupSelected}
          disabled={!multiSelectedIds.some((id) => {
            const d = docRef.current
            for (const trk of d?.tracks ?? []) {
              const c = trk.clips.find((x) => x.id === id)
              if (c?.group_id) return true
            }
            return false
          })}
          title="Ungroup selected clips (Ctrl+Shift+G)"
        >
          Ungroup
        </button>
        <span className="nle-tl-sep" />
        <button type="button" className="nle-tl-text-btn" onClick={onAddTitle} title="Add title at playhead">
          <span className="nle-tl-t">T</span> Add title
        </button>
        <div className="nle-addtrack-wrap">
          <button type="button" className="nle-tl-text-btn" onClick={() => setAddTrackOpen((v) => !v)} aria-expanded={addTrackOpen}>
            + Track
          </button>
          {addTrackOpen && (
            <div className="nle-addtrack-menu" role="menu">
              {(['overlay', 'title', 'audio_music', 'audio_camera'] as TrackKind[]).map((k) => (
                <button
                  key={k}
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setAddTrackOpen(false)
                    onAddTrack(k)
                  }}
                >
                  {k === 'overlay' ? 'Overlay (V)' : k === 'title' ? 'Title (T)' : k === 'audio_music' ? 'Music (M)' : 'Camera audio (A)'}
                </button>
              ))}
            </div>
          )}
        </div>
        <div className="nle-spacer" />
        <button
          type="button"
          className={`nle-tl-text-btn ${snapEnabled ? 'active' : ''}`}
          onClick={() => setSnapEnabled((v) => !v)}
          title={snapEnabled ? 'Snapping on' : 'Snapping off'}
          aria-pressed={snapEnabled}
        >
          Snap {snapEnabled ? 'on' : 'off'}
        </button>
        <div className="nle-zoom">
          <span className="nle-muted nle-tiny">{Math.round((pxPerSec / 32) * 100)}%</span>
          <button type="button" className="nle-icon-btn" onClick={() => setPxPerSec((p) => Math.max(6, p / 1.25))} aria-label="Zoom out" title="Zoom out">−</button>
          <input
            type="range"
            min={6}
            max={200}
            step={1}
            value={pxPerSec}
            onChange={(e) => setPxPerSec(Number(e.target.value))}
            aria-label="Timeline zoom"
          />
          <button type="button" className="nle-icon-btn" onClick={() => setPxPerSec((p) => Math.min(200, p * 1.25))} aria-label="Zoom in" title="Zoom in">+</button>
          <button type="button" className="nle-tl-text-btn" onClick={fitZoom} title="Fit timeline to width">Fit</button>
        </div>
      </div>

      <div className="nle-tl-body">
        <div className="nle-tl-heads">
          <div className="nle-tl-corner">
            <span className="nle-tl-corner-label">{tracks.length} tracks</span>
          </div>
          {tracks.map((track) => (
            <div key={track.id} className="nle-track-head" style={{ height: trackRowHeight(track) }}>
              <span className={`nle-track-badge kind-${track.kind}`}>{trackLabel(track)}</span>
              <span className="nle-track-name" title={`${track.name} ? double-click to rename`} onDoubleClick={() => {
                const next = window.prompt('Rename track', track.name)
                if (next && next.trim()) onTrackPatch?.(track.id, { name: next.trim().slice(0, 120) }, 'Rename track')
              }}>{trackDisplayName(track)}</span>
              <span className="nle-track-actions">
                {track.kind === 'audio_camera' || track.kind === 'audio_music' ? (
                  <>
                    <button
                      type="button"
                      className={`nle-mini-btn ${track.muted ? 'off' : ''}`}
                      title={track.muted ? 'Unmute track' : 'Mute track'}
                      aria-label={track.muted ? 'Unmute track' : 'Mute track'}
                      onClick={() => onToggleTrack(track.id, 'muted')}
                    >
                      {track.muted ? '🔇' : '🔊'}
                    </button>
                    <input
                      type="range"
                      className="nle-track-vol"
                      min={0}
                      max={2}
                      step={0.05}
                      defaultValue={track.volume}
                      key={`vol-${track.id}-${track.volume}`}
                      title={`Volume ${track.volume.toFixed(2)}`}
                      aria-label="Track volume"
                      onPointerUp={(e) => onTrackVolume(track.id, Number((e.target as HTMLInputElement).value))}
                      onKeyUp={(e) => onTrackVolume(track.id, Number((e.target as HTMLInputElement).value))}
                    />
                  </>
                ) : (
                  <button
                    type="button"
                    className={`nle-mini-btn ${track.hidden ? 'off' : ''}`}
                    title={track.hidden ? 'Show track' : 'Hide track'}
                    aria-label={track.hidden ? 'Show track' : 'Hide track'}
                    onClick={() => onToggleTrack(track.id, 'hidden')}
                  >
                    {track.hidden ? '🚫' : '👁'}
                  </button>
                )}
                {track.kind === 'audio_music' && (
                  <button
                    type="button"
                    className={`nle-mini-btn nle-duck-btn ${track.duck ? 'on' : ''}`}
                    title={track.duck ? 'Ducking on (lowers under camera audio)' : 'Ducking off'}
                    onClick={() => onToggleTrack(track.id, 'duck')}
                  >
                    D
                  </button>
                )}
                {track.kind.startsWith('audio') && (
                  <button type="button" className={`nle-mini-btn ${track.solo ? 'on' : ''}`} title={track.solo ? 'Solo off' : 'Solo track'} aria-label="Solo track" onClick={() => onTrackPatch?.(track.id, { solo: !track.solo }, 'Solo track')}>S</button>
                )}
                <button type="button" className={`nle-mini-btn ${track.locked ? 'on' : ''}`} title={track.locked ? 'Unlock track' : 'Lock track'} aria-label="Lock track" onClick={() => onTrackPatch?.(track.id, { locked: !track.locked }, 'Lock track')}>L</button>
                <button type="button" className="nle-mini-btn" title="Cycle track height" aria-label="Cycle track height" onClick={() => onTrackPatch?.(track.id, { height: track.height === 88 ? 58 : track.height === 58 ? 40 : 88 }, 'Resize track')}>H</button>
                <button type="button" className="nle-mini-btn" title="Move track up" aria-label="Move track up" onClick={() => onMoveTrack?.(track.id, -1)}>^</button>
                <button type="button" className="nle-mini-btn" title="Move track down" aria-label="Move track down" onClick={() => onMoveTrack?.(track.id, 1)}>v</button>
                <button
                  type="button"
                  className="nle-mini-btn nle-rm-track"
                  title="Remove track"
                  aria-label="Remove track"
                  onClick={() => onRemoveTrack(track.id)}
                >
                  x
                </button>
              </span>
            </div>
          ))}
        </div>

        <div className="nle-tl-scroll" ref={scrollRef} onScroll={updateViewport}>
          <div className="nle-lanes" ref={lanesRef} style={{ width: laneWidth }}>
            <div className="nle-ruler" onPointerDown={startScrub}>
              {ticks.filter((t) => t >= visLeftS - 5 && t <= visRightS + 5).map((t) => (
                <span key={t} className="nle-tick" style={{ left: Math.round(t * pxPerSec) }}>
                  {fmtTime(t)}
                </span>
              ))}
              <span
                className="nle-ruler-playhead"
                style={{ left: Math.round(time * pxPerSec) }}
                aria-hidden="true"
              />
            </div>
            {tracks.map((track) => {
              const here = track.clips
                .filter((c) => {
                  const ov = overrides[c.id]
                  return (!ov || !ov.trackId || ov.trackId === track.id) && clipVisible(c)
                })
              const movingIn = Object.entries(overrides)
                .filter(([id, ov]) => ov.trackId === track.id && !track.clips.some((c) => c.id === id))
                .map(([id, ov]) => ({ clip: allClips.get(id) as Clip | undefined, ov }))
                .filter((x) => Boolean(x.clip) && clipVisible({ timeline_start_s: x.ov.timeline_start_s, duration_s: x.ov.duration_s }))
              const laneCls = `nle-lane lane-${track.kind} ${track.hidden ? 'lane-hidden' : ''} ${dragOverTrack === track.id ? 'drop-target' : ''}`
              return (
                <div
                  key={track.id}
                  className={laneCls}
                  data-track-id={track.id}
                  style={{ height: trackRowHeight(track) }}
                  ref={(el) => {
                    if (el) laneEls.current.set(track.id, el)
                    else laneEls.current.delete(track.id)
                  }}
                  onPointerDown={(e) => {
                    if (e.target === e.currentTarget) {
                      setMultiSelectedIds([])
                      onSelectClip(null)
                      onSeek(xToTime(e.clientX))
                    }
                  }}
                  onDragOver={(e) => {
                    if (
                      e.dataTransfer.types.includes('application/x-asset') ||
                      e.dataTransfer.types.includes('application/x-music')
                    ) {
                      e.preventDefault()
                      setDragOverTrack(track.id)
                    }
                  }}
                  onDragLeave={() => setDragOverTrack((v) => (v === track.id ? null : v))}
                  onDrop={(e) => handleLaneDrop(e, track)}
                >
                  {here.map((c) => renderClip(track, c))}
                  {movingIn.map(({ clip, ov }) => {
                    const c = clip as Clip
                    const fakeTrack = track
                    const fakeClip = { ...c, timeline_start_s: ov.timeline_start_s, duration_s: ov.duration_s } as Clip
                    return renderClip(fakeTrack, fakeClip)
                  })}
                  {track.locked && <span className="nle-lane-lock">locked</span>}
                </div>
              )
            })}
            {snapLine !== null && (
              <div className="nle-snapline" style={{ left: Math.round(snapLine * pxPerSec) }} aria-hidden="true" />
            )}
            <div
              className={`nle-playhead ${scrubbing ? 'scrubbing' : ''}`}
              style={{ left: Math.round(time * pxPerSec) }}
              aria-hidden="true"
            >
              <span className="nle-playhead-knob" />
            </div>
          </div>
        </div>
      </div>

      {contextMenu && (() => {
        const ref = findClip(doc, contextMenu.clipId)
        if (!ref) return null
        const clip = ref.clip
        const close = () => setContextMenu(null)
        const group = 'link_group' in clip ? (clip as any).link_group : null
        return (
          <>
            <div className="nle-context-backdrop" onMouseDown={close} onContextMenu={(e) => { e.preventDefault(); close() }} />
            <div className="nle-context-menu" style={{ left: contextMenu.x, top: contextMenu.y }} role="menu">
              <button type="button" role="menuitem" onClick={() => { onCopyClip?.(clip.id); close() }}>Copy</button>
              <button type="button" role="menuitem" disabled={!canPaste} onClick={() => { onPasteClip?.(); close() }}>Paste</button>
              <button type="button" role="menuitem" onClick={() => { onDuplicate(); close() }}>Duplicate</button>
              <button type="button" role="menuitem" onClick={() => { onSplit(); close() }}>Split at playhead</button>
              <button type="button" role="menuitem" onClick={() => { onDeleteClip(); close() }}>Delete (lift)</button>
              <button type="button" role="menuitem" onClick={() => { onRippleDelete?.(clip.id); close() }}>Ripple delete</button>
              <button
                type="button"
                role="menuitem"
                disabled={multiSelectedIds.filter(clipExists).length < 2}
                onClick={() => { groupSelected(); close() }}
              >
                Group selected clips ({multiSelectedIds.filter(clipExists).length})
              </button>
              <button
                type="button"
                role="menuitem"
                disabled={!multiSelectedIds.some((id) => {
                  const d = docRef.current
                  for (const trk of d?.tracks ?? []) {
                    const c = trk.clips.find((x) => x.id === id)
                    if (c?.group_id) return true
                  }
                  return false
                })}
                onClick={() => { ungroupSelected(); close() }}
              >
                Ungroup clips
              </button>
              {(clip.kind === 'media' || clip.kind === 'audio') && (
                <button type="button" role="menuitem" onClick={() => { onDetachLink?.(clip.id); close() }}>{group ? 'Detach audio/video' : 'Link audio/video'}</button>
              )}
              {clip.kind !== 'title' && (
                <button type="button" role="menuitem" onClick={() => {
                  const raw = window.prompt('Speed multiplier (0.25 - 4.0)', String(clip.speed || 1))
                  if (raw != null) {
                    const sp = Number(raw)
                    if (Number.isFinite(sp) && sp >= 0.25 && sp <= 4) onSetClipSpeed?.(clip.id, sp)
                  }
                  close()
                }}>Speed?</button>
              )}
              {clip.kind !== 'title' && (
                <button type="button" role="menuitem" onClick={() => {
                  const raw = window.prompt('Clip volume (0 - 3)', String((clip as any).volume ?? 1))
                  if (raw != null) {
                    const vol = Number(raw)
                    if (Number.isFinite(vol)) onSetClipVolume?.(clip.id, Math.max(0, Math.min(3, vol)))
                  }
                  close()
                }}>Volume?</button>
              )}
              <button type="button" role="menuitem" onClick={() => { onOpenPanel?.('effects'); close() }}>Add effect / Transform</button>
              {clip.kind === 'media' && <button type="button" role="menuitem" onClick={() => { onOpenPanel?.('transitions'); close() }}>Add transition</button>}
              <button type="button" role="menuitem" onClick={() => {
                window.alert(`${clip.kind} clip\nstart ${clip.timeline_start_s.toFixed(2)}s ? duration ${clip.duration_s.toFixed(2)}s${'in_s' in clip ? ` ? source in ${((clip as any).in_s).toFixed(2)}s` : ''}${clip.speed ? ` ? speed ${clip.speed}x` : ''}`)
                close()
              }}>Properties</button>
            </div>
          </>
        )
      })()}
    </div>
  )
}

function trackRowHeight(track: Track): number {
  if (track.height && track.height >= 36) return track.height
  if (track.kind === 'title') return 40
  if (track.kind === 'audio_camera' || track.kind === 'audio_music') return 46
  return 58
}
