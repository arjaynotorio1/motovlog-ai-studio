import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { api } from '../api'
import ConfirmDialog from '../components/ConfirmDialog'
import VideoThumb from '../components/VideoThumb'
import {
  deriveProductionState,
  fmtDate,
  latestFinal,
  loadProjectBundles,
  platformLabel,
} from '../lib/aggregate'
import type { ProjectBundle } from '../lib/aggregate'

type SortKey = 'updated' | 'name' | 'created'
type ViewMode = 'grid' | 'list'

function matchQuery(b: ProjectBundle, q: string): boolean {
  if (!q) return true
  const hay = [
    b.project.name,
    b.project.slug,
    b.project.platform,
    ...b.media.map((m) => m.filename),
  ]
    .join(' ')
    .toLowerCase()
  return hay.includes(q)
}

export default function ProjectsPage() {
  const [params] = useSearchParams()
  const [bundles, setBundles] = useState<ProjectBundle[] | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [showCreate, setShowCreate] = useState(params.get('new') === '1')
  const [starterLinkHint, setStarterLinkHint] = useState(params.get('link') === '1')
  const [pendingDelete, setPendingDelete] = useState<{ id: string; name: string; root: string } | null>(null)
  const [deleteFiles, setDeleteFiles] = useState(true)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState('')
  const [name, setName] = useState('')
  const [platform, setPlatform] = useState('instagram_reels')
  const [duration, setDuration] = useState(45)
  const [aspect, setAspect] = useState('9:16')
  const [customAspect, setCustomAspect] = useState('')
  const [aspectMode, setAspectMode] = useState<'9:16' | '16:9' | '1:1' | 'custom'>('9:16')
  const [formError, setFormError] = useState('')
  const [fps, setFps] = useState(30)
  const [dataRoot, setDataRoot] = useState('')
  const [starterMedia, setStarterMedia] = useState('')

  const [search, setSearch] = useState('')
  const [stateFilter, setStateFilter] = useState(params.get('state') || 'all')
  const [sortKey, setSortKey] = useState<SortKey>('updated')
  const [view, setView] = useState<ViewMode>('grid')

  const refresh = useCallback(async () => {
    try {
      setBundles(await loadProjectBundles())
      setError('')
    } catch (e: any) {
      setError(e.message)
    }
  }, [])

  useEffect(() => {
    refresh()
    api.getAppSettings().then((s: any) => {
      const da = s?.editor?.default_aspect
      if (typeof da === 'string' && /^\d{1,2}:\d{1,2}$/.test(da)) {
        if (da === '9:16' || da === '16:9' || da === '1:1') {
          setAspectMode(da)
          setAspect(da)
        } else {
          setAspectMode('custom')
          setCustomAspect(da)
          setAspect(da)
        }
      }
      const df = Number(s?.editor?.default_fps || 0)
      if ([24, 25, 30, 50, 60].includes(df)) setFps(df)
    }).catch(() => {})
  }, [refresh])

  async function create(e: React.FormEvent) {
    e.preventDefault()
    if (!name.trim()) return
    if (aspectMode === 'custom' && !/^\d{1,2}:\d{1,2}$/.test(customAspect.trim())) {
      setFormError('Custom aspect must be W:H, for example 4:5 or 21:9.')
      return
    }
    setFormError('')
    setBusy(true)
    try {
      await api.createProject({
        name: name.trim(), platform, duration_s: duration, aspect, fps,
        data_root: dataRoot.trim() || null, starter_media_path: starterMedia.trim() || null,
      })
      setName('')
      setDataRoot('')
      setStarterMedia('')
      setShowCreate(false)
      setStarterLinkHint(false)
      setFormError('')
      await refresh()
    } catch (e: any) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  function askDelete(p: { id: string; name: string; root_path: string }) {
    setDeleteError('')
    setDeleteFiles(true)
    setPendingDelete({ id: p.id, name: p.name, root: p.root_path })
  }

  async function confirmDelete() {
    if (!pendingDelete) return
    setDeleting(true)
    setDeleteError('')
    try {
      await api.deleteProject(pendingDelete.id, deleteFiles)
      setPendingDelete(null)
      await refresh()
    } catch (e: any) {
      setDeleteError(e.message)
    } finally {
      setDeleting(false)
    }
  }

  async function renameProject(p: { id: string; name: string }) {
    const next = window.prompt('Rename project', p.name)
    if (!next || !next.trim() || next.trim() === p.name) return
    try {
      await api.updateProject(p.id, { name: next.trim() })
      await refresh()
    } catch (e: any) {
      setError(e.message)
    }
  }

  async function duplicateProject(p: { id: string }) {
    try {
      await api.duplicateProject(p.id)
      await refresh()
    } catch (e: any) {
      setError(e.message)
    }
  }

  async function toggleArchive(p: { id: string; archived_at?: string | null }) {
    try {
      if (p.archived_at) await api.restoreProject(p.id)
      else await api.archiveProject(p.id)
      await refresh()
    } catch (e: any) {
      setError(e.message)
    }
  }

  const derivedStates = useMemo(() => {
    const base = ['Draft', 'In Progress', 'For Review', 'Changes Requested', 'Approved', 'Exported', 'Archived']
    const set = new Set<string>(base)
    for (const b of bundles ?? []) set.add(deriveProductionState(b).label)
    return Array.from(set)
  }, [bundles])

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    let rows = (bundles ?? []).filter((b) => matchQuery(b, q))
    if (stateFilter !== 'all') {
      rows = rows.filter((b) => deriveProductionState(b).label === stateFilter)
    }
    rows = [...rows].sort((a, b) =>
      sortKey === 'name'
        ? a.project.name.localeCompare(b.project.name)
        : sortKey === 'created'
          ? b.project.created_at.localeCompare(a.project.created_at)
          : b.project.updated_at.localeCompare(a.project.updated_at),
    )
    return rows
  }, [bundles, search, stateFilter, sortKey])

  const total = bundles?.length ?? 0

  return (
    <div className="projects-page">
      <div className="page-head">
        <div>
          <h1>Projects</h1>
          <p className="page-sub muted">Manage and open your video projects.</p>
        </div>
        <button className="btn-primary" aria-expanded={showCreate} onClick={() => setShowCreate((v) => !v)}>
          {showCreate ? 'Close' : '+ New project'}
        </button>
      </div>

      {error && <p className="error" role="alert">{error}</p>}

      {showCreate && (
        <div className="modal-overlay" role="dialog" aria-modal="true" aria-label="New project" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) setShowCreate(false) }}>
          <form className="modal-card create-project-modal" onSubmit={create}>
            <div className="modal-title">New production</div>
            <div className="modal-body create-project-form">
              <div className="row">
                <label>
                  project name
                  <input
                    autoFocus
                    placeholder="e.g. Mountain Ride - Baguio Loop"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                    aria-label="Project name"
                  />
                </label>
                <label>
                  platform
                  <select value={platform} onChange={(e) => setPlatform(e.target.value)} aria-label="Platform">
                    <option value="instagram_reels">Instagram Reels</option>
                    <option value="youtube_shorts">YouTube Shorts</option>
                    <option value="tiktok">TikTok</option>
                    <option value="youtube">YouTube</option>
                  </select>
                </label>
                <label>
                  target duration (s)
                  <input
                    type="number"
                    min={5}
                    max={90}
                    value={duration}
                    onChange={(e) => setDuration(Number(e.target.value))}
                    aria-label="Target duration"
                  />
                </label>
                <label>
                  aspect ratio
                  <select
                    value={aspectMode}
                    aria-label="Aspect ratio"
                    onChange={(e) => {
                      const m = e.target.value as '9:16' | '16:9' | '1:1' | 'custom'
                      setAspectMode(m)
                      if (m !== 'custom') setAspect(m)
                      else setAspect(customAspect.trim() || '4:5')
                    }}
                  >
                    <option value="9:16">9:16 (Vertical)</option>
                    <option value="16:9">16:9 (Landscape)</option>
                    <option value="1:1">1:1 (Square)</option>
                    <option value="custom">Custom ratio?</option>
                  </select>
                </label>
                {aspectMode === 'custom' && (
                  <label>
                    custom ratio (W:H)
                    <input
                      placeholder="4:5 or 21:9"
                      value={customAspect}
                      onChange={(e) => { setCustomAspect(e.target.value); setAspect(e.target.value.trim()) }}
                      aria-label="Custom aspect ratio"
                    />
                  </label>
                )}
                <label>
                  frame rate
                  <select value={fps} onChange={(e) => setFps(Number(e.target.value))} aria-label="Frame rate">
                    {[24, 25, 30, 50, 60].map((v) => <option key={v} value={v}>{v} fps</option>)}
                  </select>
                </label>
                <label>
                  project-data destination (optional)
                  <input
                    placeholder="Default E:\Reels"
                    value={dataRoot}
                    onChange={(e) => setDataRoot(e.target.value)}
                    aria-label="Project data destination"
                  />
                </label>
                <label>
                  starter media path (optional ? link original)
                  <input
                    placeholder="D:\Footage\ride.mp4"
                    value={starterMedia}
                    onChange={(e) => setStarterMedia(e.target.value)}
                    autoFocus={starterLinkHint}
                    aria-label="Starter media path"
                  />
                </label>
              </div>
              {formError && <p className="error small" role="alert">{formError}</p>}
              <p className="muted small">
                Creates a suite project folder under the projects root (default <code>E:\Reels</code>). Starter media is
                linked in place ? originals are never copied. Aspect ratio can be 9:16, 16:9, 1:1 or any custom W:H.
              </p>
            </div>
            <div className="row modal-actions">
              <button type="button" className="secondary" disabled={busy} onClick={() => setShowCreate(false)}>Cancel</button>
              <button className="btn-primary" disabled={busy || !name.trim()} type="submit">
                {busy ? 'Creating?' : 'Create project'}
              </button>
            </div>
          </form>
        </div>
      )}

      {bundles !== null && total > 0 && (
        <div className="filter-bar">
          <input
            className="search-input"
            type="search"
            placeholder="Search projects and clips…"
            aria-label="Search projects and clips"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <select
            aria-label="Filter by state"
            value={stateFilter}
            onChange={(e) => setStateFilter(e.target.value)}
          >
            <option value="all">All status</option>
            {derivedStates.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
          <select aria-label="Sort projects" value={sortKey} onChange={(e) => setSortKey(e.target.value as SortKey)}>
            <option value="updated">Recently updated</option>
            <option value="name">Name A-Z</option>
            <option value="created">Newest created</option>
          </select>
          <span className="seg" role="group" aria-label="View mode">
            <button
              type="button"
              className={`seg-btn ${view === 'grid' ? 'active' : ''}`}
              onClick={() => setView('grid')}
            >
              Grid
            </button>
            <button
              type="button"
              className={`seg-btn ${view === 'list' ? 'active' : ''}`}
              onClick={() => setView('list')}
            >
              List
            </button>
          </span>
          <span className="muted small filter-count">
            {filtered.length} of {total}
          </span>
        </div>
      )}

      {bundles === null ? (
        <div className="empty-state">
          <p className="muted">Loading projects…</p>
        </div>
      ) : error && total === 0 ? null : total === 0 ? (
        <div className="empty-state">
          <p>No projects yet.</p>
          <p className="muted">Create your first production to start importing footage.</p>
        </div>
      ) : filtered.length === 0 ? (
        <div className="empty-state">
          <p>No projects match your filters.</p>
          <p className="muted">Clear the search or status filter to see all {total} productions.</p>
        </div>
      ) : view === 'grid' ? (
        <div className="grid project-grid">
          {filtered.map((b) => {
            const state = deriveProductionState(b)
            const final = latestFinal(b.artifacts)
            return (
              <div key={b.project.id} className="project-card-wrap">
                <Link to={`/projects/${b.project.id}`} className="project-card2">
                  <div className="pc-media">
                    {final ? (
                      <VideoThumb
                        className="pc-thumb"
                        src={`/api/artifacts/${final.id}/preview`}
                      />
                    ) : b.media.length > 0 ? (
                      <div className="pc-collage" aria-hidden="true">
                        {b.media.slice(0, 3).map((m) => (
                          <span key={m.id} className="pc-collage-tile">
                            <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5">
                              <rect x="3" y="5" width="18" height="14" rx="2" />
                              <path d="M3 9h18M8 5l-2 4M13 5l-2 4M18 5l-2 4" />
                            </svg>
                            <em>{m.probe ? `${Number(m.probe.duration).toFixed(0)}s` : ''}</em>
                            <b>{m.filename}</b>
                          </span>
                        ))}
                      </div>
                    ) : (
                      <div className="pc-media-empty">No footage yet</div>
                    )}
                  </div>
                  <div className="pc-body">
                    <div className="pc-title-row">
                      <span className="project-card-name">{b.project.name}</span>
                      <span className={`pc-dot tone-${state.tone}`} title={state.label} />
                    </div>
                    <div className="project-card-meta muted">
                      {state.label} / {b.media.length} clip{b.media.length === 1 ? '' : 's'}
                    </div>
                    <div className="project-card-foot muted small">
                      <span>Updated {fmtDate(b.project.updated_at)}</span>
                      <span className="mono path" title={b.project.root_path}>
                        {b.project.slug}
                      </span>
                    </div>
                  </div>
                </Link>
                <div className="project-card-actions">
                  <button type="button" className="btn-xs secondary" onClick={() => renameProject(b.project)} title="Rename project">Rename</button>
                  <button type="button" className="btn-xs secondary" onClick={() => duplicateProject(b.project)} title="Duplicate project metadata (no media copy)">Duplicate</button>
                  <button type="button" className="btn-xs secondary" onClick={() => toggleArchive(b.project)} title={b.project.archived_at ? 'Restore from archive' : 'Archive project'}>{b.project.archived_at ? 'Restore' : 'Archive'}</button>
                  <button type="button" className="btn-xs btn-danger-outline" onClick={() => askDelete(b.project)} aria-label={`Delete project ${b.project.name}`}>Delete</button>
                </div>
              </div>
            )
          })}
        </div>
      ) : (
        <div className="panel-table">
          <table>
            <thead>
              <tr>
                <th>Project</th>
                <th>Platform</th>
                <th>Target</th>
                <th>Status</th>
                <th>Clips</th>
                <th>Updated</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((b) => {
                const state = deriveProductionState(b)
                return (
                  <tr key={b.project.id}>
                    <td>
                      <Link to={`/projects/${b.project.id}`} className="inline-link">
                        {b.project.name}
                      </Link>
                      <div className="muted small mono">{b.project.slug}</div>
                    </td>
                    <td>{platformLabel(b.project.platform)}</td>
                    <td>{b.project.duration_s}s</td>
                    <td>
                      <span className="state-inline">
                        <span className={`pc-dot tone-${state.tone}`} /> {state.label}
                      </span>
                    </td>
                    <td>{b.media.length}</td>
                    <td>{fmtDate(b.project.updated_at)}</td>
                    <td>
                      <div className="row" style={{ gap: 4, flexWrap: 'wrap' }}>
                        <button type="button" className="secondary btn-xs" onClick={() => renameProject(b.project)}>Rename</button>
                        <button type="button" className="secondary btn-xs" onClick={() => duplicateProject(b.project)}>Duplicate</button>
                        <button type="button" className="secondary btn-xs" onClick={() => toggleArchive(b.project)}>{b.project.archived_at ? 'Restore' : 'Archive'}</button>
                        <button
                          type="button"
                          className="secondary btn-xs"
                          onClick={() => askDelete(b.project)}
                          aria-label={`Delete project ${b.project.name}`}
                        >
                          Delete
                        </button>
                      </div>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        </div>
      )}

      {pendingDelete && (
        <ConfirmDialog
          title={`Delete project “${pendingDelete.name}”?`}
          message={
            <p className="small">
              The project is removed from the library together with its jobs, artifacts, approvals, chat history and
              publish requests.
            </p>
          }
          confirmLabel="Delete project"
          busy={deleting}
          error={deleteError}
          onConfirm={confirmDelete}
          onCancel={() => {
            if (!deleting) {
              setPendingDelete(null)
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
              Also delete the project folder on disk — <span className="mono small">{pendingDelete.root}</span> (INPUT
              copies, renders, music)
            </span>
          </label>
          <p className="muted small modal-note">
            Files outside the project folder (your originals) are never touched. Active jobs block deletion.
          </p>
        </ConfirmDialog>
      )}
    </div>
  )
}
