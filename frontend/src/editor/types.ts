export type Aspect = string
export type TrackKind = 'video' | 'overlay' | 'title' | 'audio_camera' | 'audio_music'

export interface Transition {
  type: 'fade'
  duration_s: number
  alignment?: 'center' | 'start' | 'end'
}

export interface Effect {
  id: string
  type: string
  params: Record<string, number>
}

export interface TitleStyle {
  size_px: number
  color: string
  background: string
  background_opacity: number
  position: 'center' | 'top' | 'bottom'
  bold: boolean
  font?: 'sans' | 'serif' | 'mono'
  align?: 'left' | 'center' | 'right'
  animation?: 'none' | 'fade'
}

export interface ClipBase {
  id: string
  timeline_start_s: number
  duration_s: number
  speed?: number
  group_id?: string | null
}

export interface MediaClip extends ClipBase {
  kind: 'media'
  asset_id: string
  name: string
  in_s: number
  link_group?: string | null
  volume: number
  opacity: number
  transform: { x: number; y: number; scale: number }
  transition_in?: Transition | null
  transition_out?: Transition | null
  effects: Effect[]
}

export interface AudioClip extends ClipBase {
  kind: 'audio'
  asset_id: string
  in_s: number
  link_group?: string | null
  volume: number
  fade_in_s: number
  fade_out_s: number
}

export interface TitleClip extends ClipBase {
  kind: 'title'
  text: string
  style: TitleStyle
  fade_in_s: number
  fade_out_s: number
}

export interface MusicClip extends ClipBase {
  kind: 'music'
  file: string
  in_s: number
  volume: number
  fade_in_s: number
  fade_out_s: number
}

export type Clip = MediaClip | AudioClip | TitleClip | MusicClip

export interface Track {
  id: string
  kind: TrackKind
  name: string
  locked: boolean
  hidden: boolean
  muted: boolean
  solo?: boolean
  order?: number
  height?: number
  volume: number
  opacity: number
  duck: boolean
  clips: Clip[]
}

export interface Framing {
  mode: 'fill' | 'fit'
  zoom: number
  offset_x: number
  offset_y: number
}

export interface PlanDoc {
  schema_version: 1
  aspect: Aspect
  width: number
  height: number
  fps: number
  background: { type: 'color'; value: string }
  framing: Framing
  tracks: Track[]
}

export interface EditPlanResponse {
  aspect: Aspect
  doc: PlanDoc
  revision: number
  cursor: number
  max_revision: number
}

export const MIN_CLIP = 0.2
export const MIN_TITLE = 0.3
export const MAX_EFFECTS = 8

export function clone<T>(x: T): T {
  return JSON.parse(JSON.stringify(x)) as T
}

export function round3(x: number): number {
  return Math.round(x * 1000) / 1000
}

export function newId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 4)
  return `${prefix}_${rand}`
}

export function fmtTime(t: number, withHours = false): string {
  const total = Math.max(0, t)
  const h = Math.floor(total / 3600)
  const m = Math.floor((total % 3600) / 60)
  const s = Math.floor(total % 60)
  const pad = (n: number) => String(n).padStart(2, '0')
  if (withHours || h > 0) return `${pad(h)}:${pad(m)}:${pad(s)}`
  return `${pad(m)}:${pad(s)}`
}

export function timelineDuration(doc: PlanDoc): number {
  let end = 0
  for (const trk of doc.tracks) {
    for (const c of trk.clips) end = Math.max(end, c.timeline_start_s + c.duration_s)
  }
  return round3(end)
}

export interface ClipRef {
  track: Track
  clip: Clip
}

export function findClip(doc: PlanDoc, clipId: string | null | undefined): ClipRef | null {
  if (!clipId) return null
  for (const track of doc.tracks) {
    const clip = track.clips.find((c) => c.id === clipId)
    if (clip) return { track, clip }
  }
  return null
}

export function activeClip(track: Track, t: number): Clip | null {
  for (const c of track.clips) {
    if (t >= c.timeline_start_s && t < c.timeline_start_s + c.duration_s) return c
  }
  return null
}

export function linkedClips(doc: PlanDoc, clip: Clip): ClipRef[] {
  const link = (clip as MediaClip | AudioClip).link_group
  const userGroup = clip.group_id
  if (!link && !userGroup) return []
  const out: ClipRef[] = []
  for (const track of doc.tracks) {
    for (const c of track.clips) {
      if (c.id === clip.id) continue
      const sameLink = Boolean(link) && (c as MediaClip | AudioClip).link_group === link
      const sameUserGroup = Boolean(userGroup) && c.group_id === userGroup
      if (sameLink || sameUserGroup) out.push({ track, clip: c })
    }
  }
  return out
}

export function cutPoints(doc: PlanDoc): number[] {
  const set = new Set<number>([0])
  for (const trk of doc.tracks) {
    for (const c of trk.clips) {
      set.add(round3(c.timeline_start_s))
      set.add(round3(c.timeline_start_s + c.duration_s))
    }
  }
  return [...set].sort((a, b) => a - b)
}

const KIND_ORDER: Record<TrackKind, number> = {
  video: 0,
  overlay: 1,
  title: 2,
  audio_music: 3,
  audio_camera: 4,
}

export function displayTracks(doc: PlanDoc): Track[] {
  return [...doc.tracks].sort((a, b) => KIND_ORDER[a.kind] - KIND_ORDER[b.kind])
}

export function trackLabel(track: Track): string {
  const m = track.name.match(/^([VATM]\d+)/)
  if (m) return m[1]
  if (track.kind === 'video') return 'V'
  if (track.kind === 'overlay') return 'V'
  if (track.kind === 'title') return 'T'
  if (track.kind === 'audio_camera') return 'A'
  return 'M'
}

export function trackDisplayName(track: Track): string {
  const parts = track.name.split(/[·\-–]/)
  const label = parts.length > 1 ? parts.slice(1).join('–').trim() : track.name
  if (label) return label
  switch (track.kind) {
    case 'video':
      return 'Video'
    case 'overlay':
      return 'Overlay'
    case 'title':
      return 'Titles'
    case 'audio_camera':
      return 'Audio (Natural)'
    default:
      return 'Music'
  }
}

export function compatibleTrack(track: Track, kind: Clip['kind']): boolean {
  if (kind === 'media') return track.kind === 'video' || track.kind === 'overlay'
  if (kind === 'audio') return track.kind === 'audio_camera'
  if (kind === 'music') return track.kind === 'audio_music'
  return track.kind === 'title'
}

export function assetDurations(assets: { id: string; probe: Record<string, unknown> | null }[]): Record<string, number> {
  const out: Record<string, number> = {}
  for (const a of assets) {
    const d = Number(a.probe?.duration ?? 0)
    if (d > 0) out[a.id] = d
  }
  return out
}

export function sourceDuration(
  clip: Clip,
  assetDur: Record<string, number>,
  musicDur: Record<string, number>,
): number | null {
  if (clip.kind === 'media' || clip.kind === 'audio') {
    const d = assetDur[clip.asset_id]
    return d && d > 0 ? d : null
  }
  if (clip.kind === 'music') {
    const d = musicDur[clip.file]
    return d && d > 0 ? d : null
  }
  return null
}

export function resolveStart(track: Track, excludeIds: Set<string>, desired: number, dur: number): number {
  const others = track.clips
    .filter((c) => !excludeIds.has(c.id))
    .sort((a, b) => a.timeline_start_s - b.timeline_start_s)
  const want = Math.max(0, round3(desired))
  const collides = (s: number) =>
    others.some(
      (o) => s < o.timeline_start_s + o.duration_s - 1e-6 && s + dur > o.timeline_start_s + 1e-6,
    )
  if (!collides(want)) return want
  const candidates: number[] = [0]
  for (const o of others) {
    candidates.push(round3(o.timeline_start_s + o.duration_s))
    const before = round3(o.timeline_start_s - dur)
    if (before >= 0) candidates.push(before)
  }
  let best: number | null = null
  let bestDist = Infinity
  for (const cand of candidates) {
    if (cand < 0 || collides(cand)) continue
    const d = Math.abs(cand - want)
    if (d < bestDist) {
      bestDist = d
      best = cand
    }
  }
  if (best !== null) return best
  const last = others[others.length - 1]
  return last ? round3(last.timeline_start_s + last.duration_s) : want
}

export function snapCandidates(doc: PlanDoc, excludeIds: Set<string>, playhead: number): number[] {
  const out: number[] = [0, playhead]
  for (const trk of doc.tracks) {
    for (const c of trk.clips) {
      if (excludeIds.has(c.id)) continue
      out.push(c.timeline_start_s, round3(c.timeline_start_s + c.duration_s))
    }
  }
  return out
}

export function snapTime(
  t: number,
  candidates: number[],
  threshold: number,
): { time: number; snapped: boolean } {
  let best = t
  let bestDist = threshold + 1e-9
  let snapped = false
  for (const c of candidates) {
    const d = Math.abs(c - t)
    if (d <= threshold && d < bestDist) {
      best = c
      bestDist = d
      snapped = true
    }
  }
  return { time: Math.max(0, round3(best)), snapped }
}

export const EFFECT_DEFS: {
  type: string
  label: string
  hasValue: boolean
  min: number
  max: number
  step: number
  default: number
}[] = [
  { type: 'brightness', label: 'Brightness', hasValue: true, min: -1, max: 1, step: 0.01, default: 0.1 },
  { type: 'contrast', label: 'Contrast', hasValue: true, min: 0, max: 2, step: 0.01, default: 1.15 },
  { type: 'saturation', label: 'Saturation', hasValue: true, min: 0, max: 3, step: 0.01, default: 1.2 },
  { type: 'grayscale', label: 'Grayscale', hasValue: false, min: 0, max: 1, step: 1, default: 0 },
  { type: 'blur', label: 'Blur', hasValue: true, min: 0, max: 30, step: 0.5, default: 4 },
  { type: 'vignette', label: 'Vignette', hasValue: false, min: 0, max: 1, step: 1, default: 0 },
  { type: 'temperature', label: 'Temperature', hasValue: true, min: -1, max: 1, step: 0.02, default: 0.1 },
  { type: 'sharpen', label: 'Sharpen', hasValue: true, min: 0, max: 5, step: 0.1, default: 1 },
  { type: 'crop', label: 'Crop', hasValue: true, min: 0, max: 0.45, step: 0.01, default: 0.15 },
  { type: 'stabilize', label: 'Stabilize', hasValue: false, min: 0, max: 1, step: 1, default: 0 },
]

export function effectValue(fx: Effect): number {
  const v = fx.params?.value
  return typeof v === 'number' ? v : 0
}

export function describeOp(op: string): string {
  return op
}

export function hexToRgba(hex: string, alpha: number): string {
  const m = /^#?([0-9a-fA-F]{6})$/.exec(hex.trim())
  if (!m) return `rgba(0,0,0,${alpha})`
  const n = parseInt(m[1], 16)
  return `rgba(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255}, ${alpha})`
}
