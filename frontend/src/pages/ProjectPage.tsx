import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useParams } from 'react-router-dom'
import { api } from '../api'
import type { Job, MediaAsset, MusicFile, Project } from '../api'
import ConfirmDialog from '../components/ConfirmDialog'
import DirectorPanel from '../editor/DirectorPanel'
import LeftPanel from '../editor/LeftPanel'
import type { EditorTab } from '../editor/LeftPanel'
import PreviewStage from '../editor/PreviewStage'
import Timeline from '../editor/Timeline'
import type {
  Aspect,
  AudioClip,
  ClipRef,
  Effect,
  Framing,
  MediaClip,
  MusicClip,
  PlanDoc,
  TitleClip,
  Track,
  TrackKind,
} from '../editor/types'
import {
  MAX_EFFECTS,
  MIN_TITLE,
  assetDurations,
  clone,
  compatibleTrack,
  findClip,
  linkedClips,
  newId,
  resolveStart,
  round3,
  timelineDuration,
} from '../editor/types'

const ASPECT_KEY = 'studio.editor.aspect'

const STAGE_LABELS: Record<string, string> = {
  prepare: 'Preparing plan',
  render: 'Rendering tracks',
  validate: 'Validating output',
}

function fmtShort(iso: string | null | undefined): string {
  if (!iso) return ''
  try {
    return new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' })
  } catch {
    return ''
  }
}

function BrandMark() {
  return (
    <svg viewBox="0 0 32 32" width="24" height="24" fill="currentColor" aria-hidden="true">
      <path d="M12.4 6h7.4l-3.1 8.1h5.1L10.2 27l2.8-8.4H7.6L12.4 6Z" />
    </svg>
  )
}

function defaultTrackName(doc: PlanDoc, kind: TrackKind): string {
  const count = doc.tracks.filter((t) => t.kind === kind).length + 1
  const vCount = doc.tracks.filter((t) => t.kind === 'video' || t.kind === 'overlay').length + 1
  switch (kind) {
    case 'video':
      return `V${Math.max(1, doc.tracks.filter((t) => t.kind === 'video' || t.kind === 'overlay').length + 1)} · Video`
    case 'overlay':
      return `V${vCount} · Overlay`
    case 'title':
      return `T${count} · Titles`
    case 'audio_camera':
      return `A${count} · Camera audio`
    default:
      return `M${count} · Music`
  }
}

function ensureTrack(doc: PlanDoc, kind: TrackKind): Track {
  const existing = doc.tracks.find((t) => t.kind === kind)
  if (existing) return existing
  const track: Track = {
    id: newId('trk'),
    kind,
    name: defaultTrackName(doc, kind),
    locked: false,
    hidden: false,
    muted: false,
    volume: 1,
    opacity: 1,
    duck: false,
    clips: [],
  }
  doc.tracks.push(track)
  return track
}

export default function ProjectPage() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const [project, setProject] = useState<Project | null>(null)
  const [loadError, setLoadError] = useState('')
  const [loading, setLoading] = useState(true)

  const [assets, setAssets] = useState<MediaAsset[]>([])
  const [musicFiles, setMusicFiles] = useState<MusicFile[]>([])
  const [musicDur, setMusicDur] = useState<Record<string, number>>({})

  const [aspect, setAspect] = useState<Aspect>(() => {
    try {
      const saved = window.localStorage.getItem(ASPECT_KEY)
      return saved === '16:9' || saved === '9:16' ? saved : '9:16'
    } catch {
      return '9:16'
    }
  })
  const [doc, setDocState] = useState<PlanDoc | null>(null)
  const [cursor, setCursor] = useState(1)
  const [maxRevision, setMaxRevision] = useState(1)
  const [saveState, setSaveState] = useState<'saved' | 'saving' | 'error'>('saved')
  const [, setSavedAt] = useState(Date.now())

  const [tab, setTab] = useState<EditorTab>('media')
  const [selectedClipId, setSelectedClipId] = useState<string | null>(null)
  const [time, setTime] = useState(0)
  const [playing, setPlaying] = useState(false)

  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [uploading, setUploading] = useState(false)
  const [uploadingMusic, setUploadingMusic] = useState(false)
  const [rendering, setRendering] = useState(false)
  const [renderJob, setRenderJob] = useState<Job | null>(null)

  const [assetToDelete, setAssetToDelete] = useState<MediaAsset | null>(null)
  const [assetDeleting, setAssetDeleting] = useState(false)
  const [assetDeleteError, setAssetDeleteError] = useState('')

  const docRef = useRef<PlanDoc | null>(null)
  const aspectRef = useRef(aspect)
  aspectRef.current = aspect
  const cursorRef = useRef(cursor)
  cursorRef.current = cursor
  const timeRef = useRef(time)
  timeRef.current = time
  const selectedClipIdRef = useRef(selectedClipId)
  selectedClipIdRef.current = selectedClipId
  const musicDurRef = useRef(musicDur)
  musicDurRef.current = musicDur
  const assetsRef = useRef(assets)
  assetsRef.current = assets
  const planReqRef = useRef(0)
  const saveChain = useRef<Promise<void>>(Promise.resolve())

  const assetDur = useMemo(() => assetDurations(assets), [assets])

  const setDocBoth = useCallback((d: PlanDoc | null) => {
    docRef.current = d
    setDocState(d)
  }, [])

  const loadProjectData = useCallback(async () => {
    if (!id) return
    setLoading(true)
    setLoadError('')
    try {
      const [p, m, mus] = await Promise.all([api.getProject(id), api.listMedia(id), api.listMusic(id)])
      setProject(p)
      setAssets(m.assets)
      setMusicFiles(mus.files)
    } catch (e: any) {
      setLoadError(e.message || 'Could not load project')
    } finally {
      setLoading(false)
    }
  }, [id])

  useEffect(() => {
    loadProjectData()
  }, [loadProjectData])

  const loadPlan = useCallback(
    async (forAspect: Aspect) => {
      if (!id) return
      planReqRef.current += 1
      const reqId = planReqRef.current
      try {
        const res = await api.getEditPlan(id, forAspect)
        if (reqId !== planReqRef.current) return
        setDocBoth(res.doc)
        setCursor(res.cursor)
        setMaxRevision(res.max_revision)
        setTime((t) => Math.min(t, timelineDuration(res.doc)))
      } catch (e: any) {
        if (reqId === planReqRef.current) setError(e.message || 'Could not load the edit plan')
      }
    },
    [id, setDocBoth],
  )

  useEffect(() => {
    loadPlan(aspect)
    try {
      window.localStorage.setItem(ASPECT_KEY, aspect)
    } catch {
      /* ignore */
    }
  }, [aspect, loadPlan])

  const reloadPlanFromServer = useCallback(async () => {
    await saveChain.current
    try {
      const res = await api.getEditPlan(id!, aspectRef.current)
      setDocBoth(res.doc)
      setCursor(res.cursor)
      setMaxRevision(res.max_revision)
      setSelectedClipId((sel) => (sel && findClip(res.doc, sel) ? sel : null))
      setSavedAt(Date.now())
    } catch (e: any) {
      setError(e.message || 'Could not refresh the edit plan')
    }
  }, [id, setDocBoth])

  const refreshJobsFromDirector = useCallback(async () => {
    if (!id) return
    try {
      const j = await api.listJobs(id)
      const active = j.jobs.find((x) => x.status === 'queued' || x.status === 'running')
      const latest = active ?? j.jobs[0] ?? null
      if (latest) setRenderJob(latest)
      setNotice(active ? 'AI Director started a job — progress is shown below.' : 'AI Director updated the job list.')
    } catch {
      /* ignore */
    }
  }, [id])

  const commitDoc = useCallback(
    (next: PlanDoc, label: string) => {
      if (!id) return
      docRef.current = next
      setDocState(next)
      setSaveState('saving')
      void label
      const aspectForSave = next.aspect
      saveChain.current = saveChain.current.then(async () => {
        try {
          const res = await api.putEditPlan(id, aspectForSave, next)
          if (docRef.current === next) {
            setCursor(res.cursor)
            setMaxRevision(res.max_revision)
          }
          setSavedAt(Date.now())
          setSaveState('saved')
        } catch (e: any) {
          setError(`Save failed: ${e.message || 'unknown error'}`)
          setSaveState('error')
          try {
            const fresh = await api.getEditPlan(id, aspectRef.current)
            docRef.current = fresh.doc
            setDocState(fresh.doc)
            setCursor(fresh.cursor)
            setMaxRevision(fresh.max_revision)
          } catch {
            /* ignore */
          }
        }
      })
    },
    [id],
  )

  const handleUndo = useCallback(async () => {
    if (!id) return
    await saveChain.current
    if (cursorRef.current <= 1) return
    setPlaying(false)
    try {
      const res = await api.undoEditPlan(id, aspectRef.current)
      setDocBoth(res.doc)
      setCursor(res.cursor)
      setMaxRevision(res.max_revision)
      setSavedAt(Date.now())
      setSelectedClipId((sel) => (sel && findClip(res.doc, sel) ? sel : null))
      setError('')
    } catch (e: any) {
      setError(e.message || 'Nothing to undo')
    }
  }, [id, setDocBoth])

  const handleRedo = useCallback(async () => {
    if (!id) return
    await saveChain.current
    if (cursorRef.current >= maxRevisionRef.current) return
    setPlaying(false)
    try {
      const res = await api.redoEditPlan(id, aspectRef.current)
      setDocBoth(res.doc)
      setCursor(res.cursor)
      setMaxRevision(res.max_revision)
      setSavedAt(Date.now())
      setSelectedClipId((sel) => (sel && findClip(res.doc, sel) ? sel : null))
      setError('')
    } catch (e: any) {
      setError(e.message || 'Nothing to redo')
    }
  }, [id, setDocBoth])
  const maxRevisionRef = useRef(maxRevision)
  maxRevisionRef.current = maxRevision

  const switchAspect = (next: Aspect) => {
    if (next === aspectRef.current) return
    setPlaying(false)
    setSelectedClipId(null)
    setAspect(next)
  }

  const togglePlay = useCallback(() => {
    const d = docRef.current
    if (!d) return
    const dur = timelineDuration(d)
    if (dur <= 0.05) return
    setPlaying((p) => {
      if (p) return false
      if (timeRef.current >= dur - 0.02) setTime(0)
      return true
    })
  }, [])

  useEffect(() => {
    if (!playing) return
    let raf = 0
    let last = performance.now()
    const tick = (now: number) => {
      const dt = Math.min(0.25, (now - last) / 1000)
      last = now
      const d = docRef.current
      const dur = d ? timelineDuration(d) : 0
      setTime((t) => {
        const nt = t + dt
        if (nt >= dur) {
          setPlaying(false)
          return dur
        }
        return nt
      })
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [playing])

  const selectClip = useCallback((clipId: string | null) => {
    setSelectedClipId(clipId)
  }, [])

  const handleSelectTitleFromTimeline = useCallback(
    (clipId: string) => {
      setSelectedClipId(clipId)
      setTab('titles')
    },
    [],
  )

  const addAssetClip = useCallback(
    (asset: MediaAsset, trackId: string | null, desiredStart: number) => {
      const d = docRef.current
      if (!d) return
      const srcDur = Number(asset.probe?.duration ?? 0)
      if (srcDur <= 0.05) {
        setError(`'${asset.filename}' has no usable duration`)
        return
      }
      const next = clone(d)
      const wanted = trackId ? next.tracks.find((t) => t.id === trackId && compatibleTrack(t, 'media')) : null
      const videoTrack = wanted ?? ensureTrack(next, 'video')
      const dur = round3(srcDur)
      const start = resolveStart(videoTrack, new Set(), Math.max(0, desiredStart), dur)
      const lg = newId('lg')
      const vid = newId('clp')
      const vclip: MediaClip = {
        id: vid,
        kind: 'media',
        asset_id: asset.id,
        name: asset.filename,
        in_s: 0,
        timeline_start_s: start,
        duration_s: dur,
        link_group: lg,
        volume: 1,
        opacity: 1,
        transform: { x: 0, y: 0, scale: 1 },
        transition_in: null,
        transition_out: null,
        effects: [],
      }
      videoTrack.clips.push(vclip)
      if (asset.has_audio && videoTrack.kind === 'video') {
        const camTrack = ensureTrack(next, 'audio_camera')
        const astart = resolveStart(camTrack, new Set(), start, dur)
        const aclip: AudioClip = {
          id: newId('clp'),
          kind: 'audio',
          asset_id: asset.id,
          in_s: 0,
          timeline_start_s: astart,
          duration_s: dur,
          link_group: lg,
          volume: 1,
          fade_in_s: 0,
          fade_out_s: 0,
        }
        camTrack.clips.push(aclip)
      }
      commitDoc(next, `Add '${asset.filename}'`)
      setSelectedClipId(vid)
    },
    [commitDoc],
  )

  const handleAddAssetAtPlayhead = useCallback(
    (asset: MediaAsset) => {
      addAssetClip(asset, null, timeRef.current)
    },
    [addAssetClip],
  )

  const handleDropAsset = useCallback(
    (assetId: string, trackId: string | null, t: number) => {
      const asset = assetsRef.current.find((a) => a.id === assetId)
      if (!asset) return
      addAssetClip(asset, trackId, t)
    },
    [addAssetClip],
  )

  const addMusicClip = useCallback(
    async (file: string, trackId: string | null, desiredStart: number) => {
      const d = docRef.current
      if (!d || !id) return
      let total = musicDurRef.current[file] ?? 0
      if (!(total > 0)) {
        try {
          const w = await api.getWaveform(api.musicWaveformUrl(id, file))
          total = Number(w.duration_s || 0)
          if (total > 0) setMusicDur((prev) => ({ ...prev, [file]: total }))
        } catch {
          total = 0
        }
      }
      if (!(total > 0.1)) {
        setError(`Could not read the duration of '${file}'`)
        return
      }
      const cur = docRef.current
      if (!cur) return
      const next = clone(cur)
      const wanted = trackId ? next.tracks.find((t) => t.id === trackId && t.kind === 'audio_music') : null
      const track = wanted ?? ensureTrack(next, 'audio_music')
      const dur = round3(Math.min(total, 3600))
      const start = resolveStart(track, new Set(), Math.max(0, desiredStart), dur)
      const clip: MusicClip = {
        id: newId('clp'),
        kind: 'music',
        file,
        in_s: 0,
        timeline_start_s: start,
        duration_s: dur,
        volume: 1,
        fade_in_s: 0,
        fade_out_s: 0,
      }
      track.clips.push(clip)
      commitDoc(next, `Add music '${file}'`)
      setSelectedClipId(clip.id)
    },
    [commitDoc, id],
  )

  const handleAddMusicAtPlayhead = useCallback(
    (file: string) => {
      addMusicClip(file, null, timeRef.current)
    },
    [addMusicClip],
  )

  const handleDropMusic = useCallback(
    (file: string, trackId: string | null, t: number) => {
      addMusicClip(file, trackId, t)
    },
    [addMusicClip],
  )

  const handleUploadFootage = useCallback(
    async (file: File) => {
      if (!id) return
      setUploading(true)
      setError('')
      try {
        const asset = await api.uploadFootage(id, file)
        setAssets((prev) => [...prev, asset])
        const d = docRef.current
        addAssetClip(asset, null, d ? timelineDuration(d) : 0)
        setNotice(`Uploaded '${asset.filename}' into this project and added it to the end of the timeline.`)
      } catch (e: any) {
        setError(e.message || 'Upload failed')
      } finally {
        setUploading(false)
      }
    },
    [id, addAssetClip],
  )

  const handleImportPath = useCallback(
    async (path: string): Promise<boolean> => {
      if (!id) return false
      setError('')
      try {
        const asset = await api.importMedia(id, path)
        setAssets((prev) => [...prev, asset])
        const d = docRef.current
        addAssetClip(asset, null, d ? timelineDuration(d) : 0)
        setNotice(`Linked '${asset.filename}' in place — the original stays at ${asset.managed_path}`)
        return true
      } catch (e: any) {
        setError(e.message || 'Link failed')
        return false
      }
    },
    [id, addAssetClip],
  )

  const handleRelinkAsset = useCallback(
    async (assetId: string, path: string) => {
      if (!id) return null
      const updated = await api.relinkMedia(id, assetId, path)
      setAssets((prev) => prev.map((a) => (a.id === updated.id ? updated : a)))
      setNotice(`Relinked '${updated.filename}' to ${updated.managed_path}`)
      return updated
    },
    [id],
  )

  const handleUploadMusic = useCallback(
    async (file: File) => {
      if (!id) return
      setUploadingMusic(true)
      setError('')
      try {
        await api.uploadMusic(id, file)
        const mus = await api.listMusic(id)
        setMusicFiles(mus.files)
        setNotice(`Uploaded music '${file.name}'. Drag it to the music track or click + Add.`)
      } catch (e: any) {
        setError(e.message || 'Music upload failed')
      } finally {
        setUploadingMusic(false)
      }
    },
    [id],
  )

  const confirmDeleteAsset = useCallback(async () => {
    if (!assetToDelete || !id) return
    setAssetDeleting(true)
    setAssetDeleteError('')
    try {
      await api.deleteMedia(id, assetToDelete.id)
      setAssets((prev) => prev.filter((a) => a.id !== assetToDelete.id))
      const d = docRef.current
      if (d) {
        const next = clone(d)
        let removed = false
        for (const t of next.tracks) {
          const before = t.clips.length
          t.clips = t.clips.filter(
            (c) => !((c.kind === 'media' || c.kind === 'audio') && c.asset_id === assetToDelete.id),
          )
          if (t.clips.length !== before) removed = true
        }
        if (removed) {
          const sel = selectedClipIdRef.current
          if (sel && !findClip(next, sel)) setSelectedClipId(null)
          commitDoc(next, `Remove clips of '${assetToDelete.filename}'`)
        }
      }
      setAssetToDelete(null)
    } catch (e: any) {
      setAssetDeleteError(e.message || 'Delete failed')
    } finally {
      setAssetDeleting(false)
    }
  }, [assetToDelete, id, commitDoc])

  const handleSplit = useCallback(() => {
    const d = docRef.current
    const sel = selectedClipIdRef.current
    if (!d || !sel) return
    const ref = findClip(d, sel)
    if (!ref) return
    const at = timeRef.current
    if (!(at > ref.clip.timeline_start_s + 0.15 && at < ref.clip.timeline_start_s + ref.clip.duration_s - 0.15)) {
      setError('Move the playhead inside the selected clip to split it.')
      return
    }
    const next = clone(d)
    const refN = findClip(next, sel)
    if (!refN) return
    const group: ClipRef[] = [refN, ...linkedClips(next, refN.clip)]
    const newGroup = newId('lg')
    let did = false
    for (const g of group) {
      const clip = g.clip
      if (!(at > clip.timeline_start_s + 0.15 && at < clip.timeline_start_s + clip.duration_s - 0.15)) continue
      const leftDur = round3(at - clip.timeline_start_s)
      const rightDur = round3(clip.duration_s - leftDur)
      const right = clone(clip)
      right.id = newId('clp')
      right.timeline_start_s = round3(at)
      right.duration_s = rightDur
      if ('in_s' in right) {
        right.in_s = round3((clip as MediaClip | AudioClip | MusicClip).in_s + leftDur)
      }
      if ('link_group' in right && (right as MediaClip).link_group) {
        ;(right as MediaClip).link_group = newGroup
        ;(clip as MediaClip).link_group = newGroup
      }
      clip.duration_s = leftDur
      g.track.clips.push(right)
      did = true
    }
    if (!did) return
    commitDoc(next, 'Split clip at playhead')
  }, [commitDoc])

  const handleDuplicate = useCallback(() => {
    const d = docRef.current
    const sel = selectedClipIdRef.current
    if (!d || !sel) return
    const next = clone(d)
    const refN = findClip(next, sel)
    if (!refN) return
    const group: ClipRef[] = [refN, ...linkedClips(next, refN.clip)]
    const exclOn = (trackId: string) =>
      new Set(group.filter((g) => g.track.id === trackId).map((g) => g.clip.id))
    const primaryDesired = refN.clip.timeline_start_s + refN.clip.duration_s
    const primaryStart = resolveStart(refN.track, exclOn(refN.track.id), primaryDesired, refN.clip.duration_s)
    const shift = primaryStart - refN.clip.timeline_start_s
    const newGroup = newId('lg')
    let newPrimaryId: string | null = null
    group.forEach((g, idx) => {
      const copy = clone(g.clip)
      copy.id = newId('clp')
      if ('link_group' in copy && (copy as MediaClip).link_group) {
        ;(copy as MediaClip).link_group = newGroup
      }
      const trk = next.tracks.find((t) => t.id === g.track.id)
      if (!trk) return
      const desired = Math.max(0, g.clip.timeline_start_s + shift)
      const excl = exclOn(g.track.id)
      excl.add(g.clip.id)
      const start = resolveStart(trk, excl, desired, g.clip.duration_s)
      copy.timeline_start_s = round3(start)
      trk.clips.push(copy)
      if (idx === 0) newPrimaryId = copy.id
    })
    if (!newPrimaryId) return
    const npid = newPrimaryId
    commitDoc(next, 'Duplicate clip')
    setSelectedClipId(npid)
  }, [commitDoc])

  const removeClipGroup = (next: PlanDoc, clipId: string): boolean => {
    const ref = findClip(next, clipId)
    if (!ref) return false
    const ids = new Set([clipId, ...linkedClips(next, ref.clip).map((l) => l.clip.id)])
    for (const t of next.tracks) t.clips = t.clips.filter((c) => !ids.has(c.id))
    return true
  }

  const handleDeleteSelected = useCallback(() => {
    const d = docRef.current
    const sel = selectedClipIdRef.current
    if (!d || !sel) return
    const next = clone(d)
    if (!removeClipGroup(next, sel)) return
    commitDoc(next, 'Delete clip')
    setSelectedClipId(null)
  }, [commitDoc])

  const handleAddTitle = useCallback(() => {
    const d = docRef.current
    if (!d) return
    const next = clone(d)
    const track = ensureTrack(next, 'title')
    const dur = 2.5
    const start = resolveStart(track, new Set(), timeRef.current, dur)
    const clip: TitleClip = {
      id: newId('clp'),
      kind: 'title',
      timeline_start_s: start,
      duration_s: dur,
      text: 'New Title',
      style: {
        size_px: 72,
        color: '#ffffff',
        background: '#000000',
        background_opacity: 0.55,
        position: 'center',
        bold: true,
      },
      fade_in_s: 0,
      fade_out_s: 0,
    }
    track.clips.push(clip)
    commitDoc(next, 'Add title')
    setSelectedClipId(clip.id)
    setTab('titles')
  }, [commitDoc])

  const handleUpdateTitle = useCallback(
    (clipId: string, patch: Record<string, unknown>, label: string) => {
      const d = docRef.current
      if (!d) return
      const next = clone(d)
      const ref = findClip(next, clipId)
      if (!ref || ref.clip.kind !== 'title') return
      const clip = ref.clip as TitleClip
      if (typeof patch.text === 'string' && patch.text.trim()) clip.text = patch.text.trim().slice(0, 240)
      if (patch.style && typeof patch.style === 'object') {
        clip.style = { ...clip.style, ...(patch.style as Partial<TitleClip['style']>) }
        clip.style.size_px = Math.max(12, Math.min(240, Math.round(clip.style.size_px)))
        clip.style.background_opacity = Math.max(0, Math.min(1, clip.style.background_opacity))
      }
      if (typeof patch.duration_s === 'number') {
        let dur = Math.max(MIN_TITLE, patch.duration_s)
        let nextStart = Infinity
        for (const c of ref.track.clips) {
          if (c.id !== clip.id && c.timeline_start_s >= clip.timeline_start_s + clip.duration_s - 1e-6) {
            nextStart = Math.min(nextStart, c.timeline_start_s)
          }
        }
        if (Number.isFinite(nextStart)) dur = Math.min(dur, Math.max(MIN_TITLE, nextStart - clip.timeline_start_s))
        clip.duration_s = round3(dur)
      }
      if (typeof patch.timeline_start_s === 'number') {
        clip.timeline_start_s = Math.max(0, patch.timeline_start_s)
      }
      commitDoc(next, label)
    },
    [commitDoc],
  )

  const handleTransition = useCallback(
    (clipId: string, edge: 'in' | 'out', enabled: boolean, duration: number) => {
      const d = docRef.current
      if (!d) return
      const next = clone(d)
      const ref = findClip(next, clipId)
      if (!ref || ref.clip.kind !== 'media') return
      const clip = ref.clip as MediaClip
      const dur = round3(Math.max(0.05, Math.min(duration, Math.max(0.05, clip.duration_s / 2))))
      if (edge === 'in') clip.transition_in = enabled ? { type: 'fade', duration_s: dur } : null
      else clip.transition_out = enabled ? { type: 'fade', duration_s: dur } : null
      commitDoc(next, enabled ? `Add fade ${edge}` : `Remove fade ${edge}`)
    },
    [commitDoc],
  )

  const handleAddEffect = useCallback(
    (clipId: string, type: string, value: number) => {
      const d = docRef.current
      if (!d) return
      const next = clone(d)
      const ref = findClip(next, clipId)
      if (!ref || ref.clip.kind !== 'media') return
      const clip = ref.clip as MediaClip
      if (clip.effects.length >= MAX_EFFECTS) {
        setError('Effect limit reached on this clip (8).')
        return
      }
      const fx: Effect = {
        id: newId('fx'),
        type,
        params: type === 'grayscale' || type === 'vignette' ? {} : { value },
      }
      clip.effects.push(fx)
      commitDoc(next, `Add effect '${type}'`)
    },
    [commitDoc],
  )

  const handleUpdateEffect = useCallback(
    (clipId: string, effectId: string, value: number) => {
      const d = docRef.current
      if (!d) return
      const next = clone(d)
      const ref = findClip(next, clipId)
      if (!ref || ref.clip.kind !== 'media') return
      const clip = ref.clip as MediaClip
      const fx = clip.effects.find((e) => e.id === effectId)
      if (!fx) return
      fx.params = { ...fx.params, value: Number(value.toFixed(3)) }
      commitDoc(next, `Adjust effect '${fx.type}'`)
    },
    [commitDoc],
  )

  const handleRemoveEffect = useCallback(
    (clipId: string, effectId: string) => {
      const d = docRef.current
      if (!d) return
      const next = clone(d)
      const ref = findClip(next, clipId)
      if (!ref || ref.clip.kind !== 'media') return
      const clip = ref.clip as MediaClip
      const before = clip.effects.length
      clip.effects = clip.effects.filter((e) => e.id !== effectId)
      if (clip.effects.length !== before) commitDoc(next, 'Remove effect')
    },
    [commitDoc],
  )

  const handleFramingCommit = useCallback(
    (patch: Partial<Framing>) => {
      const d = docRef.current
      if (!d) return
      const merged: Framing = { ...d.framing, ...patch }
      const nextFraming: Framing = {
        mode: merged.mode === 'fit' ? 'fit' : 'fill',
        zoom: round3(Math.max(1, Math.min(3, Number(merged.zoom)))),
        offset_x: Math.max(-1, Math.min(1, Math.round(Number(merged.offset_x) * 100) / 100)),
        offset_y: Math.max(-1, Math.min(1, Math.round(Number(merged.offset_y) * 100) / 100)),
      }
      if (JSON.stringify(nextFraming) === JSON.stringify(d.framing)) return
      const next = clone(d)
      next.framing = nextFraming
      commitDoc(next, 'Update framing')
    },
    [commitDoc],
  )

  const handleAddTrack = useCallback(
    (kind: TrackKind) => {
      const d = docRef.current
      if (!d) return
      const next = clone(d)
      const track: Track = {
        id: newId('trk'),
        kind,
        name: defaultTrackName(next, kind),
        locked: false,
        hidden: false,
        muted: false,
        volume: 1,
        opacity: 1,
        duck: false,
        clips: [],
      }
      next.tracks.push(track)
      commitDoc(next, `Add ${kind} track`)
    },
    [commitDoc],
  )

  const handleRemoveTrack = useCallback(
    (trackId: string) => {
      const d = docRef.current
      if (!d) return
      const next = clone(d)
      const trk = next.tracks.find((t) => t.id === trackId)
      if (!trk) return
      next.tracks = next.tracks.filter((t) => t.id !== trackId)
      const sel = selectedClipIdRef.current
      if (sel && !findClip(next, sel)) setSelectedClipId(null)
      commitDoc(next, `Remove track '${trk.name || trk.kind}'`)
    },
    [commitDoc],
  )

  const handleToggleTrack = useCallback(
    (trackId: string, field: 'hidden' | 'muted' | 'duck') => {
      const d = docRef.current
      if (!d) return
      const next = clone(d)
      const trk = next.tracks.find((t) => t.id === trackId)
      if (!trk) return
      trk[field] = !trk[field]
      commitDoc(next, `Toggle ${field} on '${trk.name || trk.kind}'`)
    },
    [commitDoc],
  )

  const handleTrackVolume = useCallback(
    (trackId: string, volume: number) => {
      const d = docRef.current
      if (!d) return
      const next = clone(d)
      const trk = next.tracks.find((t) => t.id === trackId)
      if (!trk) return
      const v = Math.max(0, Math.min(3, Math.round(volume * 100) / 100))
      if (Math.abs(trk.volume - v) < 0.001) return
      trk.volume = v
      commitDoc(next, `Set volume on '${trk.name || trk.kind}'`)
    },
    [commitDoc],
  )

  const handleRender = useCallback(async () => {
    if (!id) return
    const d = docRef.current
    if (!d) return
    if (timelineDuration(d) <= 0.05) {
      setError('The timeline is empty — add at least one clip before rendering.')
      return
    }
    await saveChain.current
    setPlaying(false)
    setRendering(true)
    setError('')
    try {
      const job = await api.createJob(id, {
        job_type: 'timeline',
        options: { platform: project?.platform ?? 'instagram_reels', aspect: d.aspect },
      })
      setRenderJob(job)
      setNotice('Timeline render queued. Progress will appear here; final export unlocks after approval.')
    } catch (e: any) {
      setError(e.message || 'Could not start the timeline render')
    } finally {
      setRendering(false)
    }
  }, [id, project?.platform])

  useEffect(() => {
    if (!renderJob || !['queued', 'running'].includes(renderJob.status)) return
    const jobId = renderJob.id
    const t = setInterval(async () => {
      try {
        const j = await api.getJob(jobId)
        setRenderJob(j)
        if (j.status === 'succeeded') {
          setNotice('Render complete — review it and approve before export on Review & Export.')
        } else if (j.status === 'failed') {
          setError(`Timeline render failed: ${j.error || 'see job log for details'}`)
        }
      } catch {
        /* keep polling */
      }
    }, 1500)
    return () => clearInterval(t)
  }, [renderJob?.id, renderJob?.status]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!notice) return
    const t = setTimeout(() => setNotice(''), 9000)
    return () => clearTimeout(t)
  }, [notice])

  const actionsRef = useRef({
    undo: handleUndo,
    redo: handleRedo,
    split: handleSplit,
    duplicate: handleDuplicate,
    remove: handleDeleteSelected,
    toggle: togglePlay,
  })
  actionsRef.current = {
    undo: handleUndo,
    redo: handleRedo,
    split: handleSplit,
    duplicate: handleDuplicate,
    remove: handleDeleteSelected,
    toggle: togglePlay,
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null
      const typing =
        target &&
        (target.tagName === 'INPUT' ||
          target.tagName === 'TEXTAREA' ||
          target.tagName === 'SELECT' ||
          target.isContentEditable)
      if (typing) return
      const mod = e.ctrlKey || e.metaKey
      const key = e.key.toLowerCase()
      if (mod && key === 'z') {
        e.preventDefault()
        if (e.shiftKey) void actionsRef.current.redo()
        else void actionsRef.current.undo()
        return
      }
      if (mod && key === 'y') {
        e.preventDefault()
        void actionsRef.current.redo()
        return
      }
      if (mod && key === 'd') {
        e.preventDefault()
        actionsRef.current.duplicate()
        return
      }
      if (mod && key === 'b') {
        e.preventDefault()
        actionsRef.current.split()
        return
      }
      if (e.key === ' ') {
        e.preventDefault()
        actionsRef.current.toggle()
        return
      }
      if (e.key === 'Delete' || e.key === 'Backspace') {
        if (selectedClipIdRef.current) {
          e.preventDefault()
          actionsRef.current.remove()
        }
        return
      }
      if (e.key === 'ArrowLeft') {
        e.preventDefault()
        setTime((t) => Math.max(0, t - 1 / 30))
        return
      }
      if (e.key === 'ArrowRight') {
        e.preventDefault()
        const d = docRef.current
        const dur = d ? timelineDuration(d) : 0
        setTime((t) => Math.min(dur, t + 1 / 30))
        return
      }
      if (e.key === 'Escape') setSelectedClipId(null)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const currentDoc = doc
  const duration = currentDoc ? timelineDuration(currentDoc) : 0
  const saveLabel = saveState === 'saving' ? 'Saving…' : saveState === 'error' ? 'Save failed' : 'Saved just now'

  if (loading && !project) {
    return <div className="editor-fallback muted">Loading editor…</div>
  }
  if (loadError && !project) {
    return (
      <div className="editor-fallback">
        <p className="error">{loadError}</p>
        <Link to="/">← Back to projects</Link>
      </div>
    )
  }
  if (!project) {
    return null
  }

  return (
    <div className="nle-editor">
      <header className="nle-topbar">
        <div className="nle-brand">
          <BrandMark />
          <span className="nle-brand-text">
            AI-VID
            <small>PRODUCTION SUITE</small>
          </span>
        </div>
        <nav className="nle-crumb" aria-label="Breadcrumb">
          <Link to="/" className="nle-crumb-link">Project</Link>
          <span className="nle-crumb-sep">›</span>
          <span className="nle-crumb-name" title={project.name}>{project.name}</span>
        </nav>
        <div className="nle-topbar-spacer" />
        <div className="nle-history">
          <button
            type="button"
            className="nle-icon-btn"
            onClick={handleUndo}
            disabled={cursor <= 1}
            title="Undo (Ctrl+Z)"
            aria-label="Undo"
          >
            <svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M7.5 5 4 8.5 7.5 12" strokeLinecap="round" strokeLinejoin="round" /><path d="M4.5 8.5h7a4 4 0 0 1 0 8H9" strokeLinecap="round" /></svg>
          </button>
          <button
            type="button"
            className="nle-icon-btn"
            onClick={handleRedo}
            disabled={cursor >= maxRevision}
            title="Redo (Ctrl+Shift+Z)"
            aria-label="Redo"
          >
            <svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true"><path d="M12.5 5 16 8.5 12.5 12" strokeLinecap="round" strokeLinejoin="round" /><path d="M15.5 8.5h-7a4 4 0 0 0 0 8H11" strokeLinecap="round" /></svg>
          </button>
        </div>
        <div className={`nle-savepill ${saveState}`} title={`Revision ${cursor} of ${maxRevision}`}>
          <span className="nle-save-check" aria-hidden="true">✓</span>
          <span className="nle-save-label">Save</span>
          <span className="nle-save-state">{saveLabel}</span>
        </div>
        <div className="nle-aspects" role="group" aria-label="Aspect versions">
          <button
            type="button"
            className={aspect === '16:9' ? 'active' : ''}
            onClick={() => switchAspect('16:9')}
            title="Edit the 16:9 version"
          >
            16:9
          </button>
          <button
            type="button"
            className={aspect === '9:16' ? 'active' : ''}
            onClick={() => switchAspect('9:16')}
            title="Edit the 9:16 version"
          >
            9:16
          </button>
        </div>
        <button
          type="button"
          className="nle-render-btn"
          onClick={handleRender}
          disabled={rendering || !currentDoc || duration <= 0.05}
          title="Render the open aspect version with the timeline renderer"
        >
          {rendering ? 'Starting…' : renderJob && ['queued', 'running'].includes(renderJob.status) ? 'Rendering…' : 'Render'}
        </button>
      </header>

      {error && (
        <div className="nle-banner error" role="alert">
          <span>{error}</span>
          <button type="button" className="nle-icon-btn" onClick={() => setError('')} aria-label="Dismiss error">×</button>
        </div>
      )}
      {notice && !error && (
        <div className="nle-banner notice" role="status">
          <span>{notice}</span>
          {renderJob && renderJob.status === 'succeeded' && (
            <Link to="/approvals" className="nle-banner-link">Open Review &amp; Export →</Link>
          )}
          <button type="button" className="nle-icon-btn" onClick={() => setNotice('')} aria-label="Dismiss notice">×</button>
        </div>
      )}
      {renderJob && (
        <div className="nle-renderbar" role="status">
          <span className={`nle-render-dot ${renderJob.status}`} />
          <span>
            Timeline render <strong>{renderJob.status}</strong>
            {renderJob.started_at ? ` · started ${fmtShort(renderJob.started_at)}` : ''}
            {renderJob.finished_at ? ` · finished ${fmtShort(renderJob.finished_at)}` : ''}
          </span>
          {renderJob.stages.length > 0 && (
            <span className="nle-render-stages">
              {renderJob.stages.map((s) => (
                <span key={s.name} className={`nle-stage-chip stage-${s.status}`} title={s.error_details || s.name}>
                  {STAGE_LABELS[s.name] ?? s.name}: {s.status}
                </span>
              ))}
            </span>
          )}
          {renderJob.status === 'succeeded' && (
            <Link to="/approvals" className="nle-banner-link">Review &amp; approve →</Link>
          )}
          {renderJob.status === 'failed' && <span className="nle-error-text">{renderJob.error?.slice(0, 160)}</span>}
          <button type="button" className="nle-icon-btn nle-render-close" onClick={() => setRenderJob(null)} aria-label="Hide render status" title="Hide">×</button>
        </div>
      )}

      {!currentDoc ? (
        <div className="editor-fallback muted">Loading timeline…</div>
      ) : (
        <div className="nle-grid">
          <LeftPanel
            projectId={id!}
            tab={tab}
            onTab={setTab}
            assets={assets}
            uploading={uploading}
            onUploadFootage={handleUploadFootage}
            onImportPath={handleImportPath}
            onRelinkAsset={handleRelinkAsset}
            onDeleteAsset={(a) => {
              setAssetDeleteError('')
              setAssetToDelete(a)
            }}
            onAddAssetAtPlayhead={handleAddAssetAtPlayhead}
            musicFiles={musicFiles}
            uploadingMusic={uploadingMusic}
            onUploadMusic={handleUploadMusic}
            onAddMusicAtPlayhead={handleAddMusicAtPlayhead}
            musicDur={musicDur}
            onMusicDuration={(file, dur) => setMusicDur((prev) => (prev[file] ? prev : { ...prev, [file]: dur }))}
            doc={currentDoc}
            selectedClipId={selectedClipId}
            onSelectClip={(cid) => setSelectedClipId(cid)}
            onAddTitle={handleAddTitle}
            onUpdateTitle={handleUpdateTitle}
            onDeleteSelected={handleDeleteSelected}
            onTransition={handleTransition}
            onAddEffect={handleAddEffect}
            onUpdateEffect={handleUpdateEffect}
            onRemoveEffect={handleRemoveEffect}
          />

          <main className="nle-center">
            <PreviewStage
              projectId={id!}
              assets={assets}
              doc={currentDoc}
              time={time}
              playing={playing}
              onSeek={(t) => setTime(Math.max(0, Math.min(t, duration)))}
              onTogglePlay={togglePlay}
              onFramingCommit={handleFramingCommit}
            />
            <Timeline
              projectId={id!}
              doc={currentDoc}
              time={time}
              playing={playing}
              selectedClipId={selectedClipId}
              assetDur={assetDur}
              musicDur={musicDur}
              canUndo={cursor > 1}
              canRedo={cursor < maxRevision}
              onSeek={(t) => setTime(Math.max(0, Math.min(t, duration)))}
              onSelectClip={selectClip}
              onCommit={commitDoc}
              onUndo={handleUndo}
              onRedo={handleRedo}
              onSplit={handleSplit}
              onDuplicate={handleDuplicate}
              onDeleteClip={handleDeleteSelected}
              onAddTitle={handleAddTitle}
              onAddTrack={handleAddTrack}
              onRemoveTrack={handleRemoveTrack}
              onToggleTrack={handleToggleTrack}
              onTrackVolume={handleTrackVolume}
              onDropAsset={handleDropAsset}
              onDropMusic={handleDropMusic}
              onEditTitle={handleSelectTitleFromTimeline}
            />
          </main>

          <DirectorPanel
            projectId={id!}
            cursor={cursor}
            targetDuration={project.duration_s}
            onPlanChanged={reloadPlanFromServer}
            onUndo={handleUndo}
            onJobCreated={refreshJobsFromDirector}
            onProjectDeleted={() => navigate('/')}
          />
        </div>
      )}

      {assetToDelete && (
        <ConfirmDialog
          title={
            assetToDelete.storage_mode === 'linked'
              ? `Remove '${assetToDelete.filename}' from this project?`
              : `Delete uploaded '${assetToDelete.filename}'?`
          }
          message={
            assetToDelete.storage_mode === 'linked' ? (
              <>
                <p>
                  This removes the linked clip and any timeline clips that use it (undoable). The original
                  file is <strong>not deleted or modified</strong>:
                </p>
                <code className="nle-relink-old">{assetToDelete.managed_path}</code>
              </>
            ) : (
              <p>
                The uploaded copy stored inside this project will be deleted, and any timeline clips that
                use it will be removed (undoable).
              </p>
            )
          }
          confirmLabel={assetToDelete.storage_mode === 'linked' ? 'Remove from project' : 'Delete copy'}
          busy={assetDeleting}
          error={assetDeleteError}
          onConfirm={confirmDeleteAsset}
          onCancel={() => setAssetToDelete(null)}
        />
      )}
    </div>
  )
}
