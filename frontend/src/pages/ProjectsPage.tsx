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

type SortKey = 'updated' | 'name'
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
  const [pendingDelete, setPendingDelete] = useState<{ id: string; name: string; root: string } | null>(null)
  const [deleteFiles, setDeleteFiles] = useState(true)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState('')
  const [name, setName] = useState('')
  const [platform, setPlatform] = useState('instagram_reels')
  const [duration, setDuration] = useState(45)

  const [search, setSearch] = useState('')
  const [stateFilter, setStateFilter] = useState('all')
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
  }, [refresh])

  async function create(e: React.FormEvent) {
    e.preventDefault()
    if (!name.trim()) return
    setBusy(true)
    try {
      await api.createProject({ name: name.trim(), platform, duration_s: duration })
      setName('')
      setShowCreate(false)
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

  const derivedStates = useMemo(() => {
    const set = new Set<string>()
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

      {error && <p className="error">{error}</p>}

      {showCreate && (
        <form className="form-panel create-project-form" onSubmit={create}>
          <h2>New production</h2>
          <div className="row">
            <label>
              project name
              <input
                autoFocus
                placeholder="e.g. Mountain Ride - Baguio Loop"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            <label>
              platform
              <select value={platform} onChange={(e) => setPlatform(e.target.value)}>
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
              />
            </label>
            <button className="btn-primary" disabled={busy || !name.trim()}>
              {busy ? 'Creating…' : 'Create project'}
            </button>
          </div>
          <p className="muted small">
            Creates a suite project folder under the projects root (default <code>E:\Reels</code>).
          </p>
        </form>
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
            <option value="name">Name A–Z</option>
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
                <button
                  type="button"
                  className="card-del"
                  aria-label={`Delete project ${b.project.name}`}
                  title="Delete project…"
                  onClick={() => askDelete(b.project)}
                >
                  ×
                </button>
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
                      <button
                        type="button"
                        className="secondary btn-xs"
                        onClick={() => askDelete(b.project)}
                        aria-label={`Delete project ${b.project.name}`}
                      >
                        Delete
                      </button>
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
