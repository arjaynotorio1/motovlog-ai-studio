import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../api'
import type { Project } from '../api'

const PLATFORM_LABELS: Record<string, string> = {
  instagram_reels: 'Instagram Reels',
  youtube_shorts: 'YouTube Shorts',
  tiktok: 'TikTok',
  youtube: 'YouTube',
}

const STATUS_LABELS: Record<string, string> = {
  ready: 'Ready',
  creating: 'Creating',
  error: 'Error',
}

function statusBadge(status: string): string {
  if (status === 'ready') return 'succeeded'
  if (status === 'error') return 'failed'
  return 'running'
}

function platformLabel(platform: string): string {
  return PLATFORM_LABELS[platform] ?? platform
}

function formatUpdated(iso: string): string {
  try {
    const d = new Date(iso)
    return d.toLocaleDateString(undefined, { month: 'short', day: '2-digit', year: 'numeric' })
  } catch {
    return iso
  }
}

type SortKey = 'updated' | 'name'
type ViewMode = 'grid' | 'list'

export default function ProjectsPage() {
  const [projects, setProjects] = useState<Project[]>([])
  const [loaded, setLoaded] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [showCreate, setShowCreate] = useState(false)
  const [name, setName] = useState('')
  const [platform, setPlatform] = useState('instagram_reels')
  const [duration, setDuration] = useState(45)

  const [search, setSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState('all')
  const [sortKey, setSortKey] = useState<SortKey>('updated')
  const [view, setView] = useState<ViewMode>('grid')

  async function refresh() {
    try {
      const body = await api.listProjects()
      setProjects(body.projects)
      setError('')
    } catch (e: any) {
      setError(e.message)
    } finally {
      setLoaded(true)
    }
  }

  useEffect(() => {
    refresh()
  }, [])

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

  const statuses = useMemo(() => {
    const set = new Set<string>()
    projects.forEach((p) => set.add(p.status))
    return Array.from(set)
  }, [projects])

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    let rows = projects
    if (q) {
      rows = rows.filter(
        (p) =>
          p.name.toLowerCase().includes(q) ||
          p.slug.toLowerCase().includes(q) ||
          p.platform.toLowerCase().includes(q),
      )
    }
    if (statusFilter !== 'all') rows = rows.filter((p) => p.status === statusFilter)
    rows = [...rows].sort((a, b) =>
      sortKey === 'name' ? a.name.localeCompare(b.name) : b.updated_at.localeCompare(a.updated_at),
    )
    return rows
  }, [projects, search, statusFilter, sortKey])

  return (
    <div className="projects-page">
      <div className="page-head">
        <div>
          <h1>Projects</h1>
          <p className="page-sub muted">All productions in your workspace.</p>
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

      {projects.length > 0 && (
        <div className="filter-bar">
          <input
            className="search-input"
            type="search"
            placeholder="Search projects…"
            aria-label="Search projects"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          <select aria-label="Filter by status" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
            <option value="all">All status</option>
            {statuses.map((s) => (
              <option key={s} value={s}>
                {STATUS_LABELS[s] ?? s}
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
            {filtered.length} of {projects.length}
          </span>
        </div>
      )}

      {!loaded ? (
        <div className="empty-state">
          <p className="muted">Loading projects…</p>
        </div>
      ) : error && projects.length === 0 ? null : projects.length === 0 ? (
        <div className="empty-state">
          <p>No projects yet.</p>
          <p className="muted">Create your first production to start importing footage.</p>
        </div>
      ) : filtered.length === 0 ? (
        <div className="empty-state">
          <p>No projects match your filters.</p>
          <p className="muted">Clear the search or status filter to see all {projects.length} productions.</p>
        </div>
      ) : view === 'grid' ? (
        <div className="grid project-grid">
          {filtered.map((p) => (
            <Link key={p.id} to={`/projects/${p.id}`} className="project-card2">
              <div className="project-card-head">
                <span className="project-card-name">{p.name}</span>
                <span className={`badge badge-${statusBadge(p.status)}`}>{STATUS_LABELS[p.status] ?? p.status}</span>
              </div>
              <div className="project-card-meta muted">
                {platformLabel(p.platform)} · {p.duration_s}s target
              </div>
              <div className="project-card-foot muted small">
                <span>Updated {formatUpdated(p.updated_at)}</span>
                <span className="mono path" title={p.root_path}>
                  {p.slug}
                </span>
              </div>
            </Link>
          ))}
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
                <th>Updated</th>
              </tr>
            </thead>
            <tbody>
              {filtered.map((p) => (
                <tr key={p.id}>
                  <td>
                    <Link to={`/projects/${p.id}`} className="inline-link">
                      {p.name}
                    </Link>
                    <div className="muted small mono">{p.slug}</div>
                  </td>
                  <td>{platformLabel(p.platform)}</td>
                  <td>{p.duration_s}s</td>
                  <td>
                    <span className={`badge badge-${statusBadge(p.status)}`}>{STATUS_LABELS[p.status] ?? p.status}</span>
                  </td>
                  <td>{formatUpdated(p.updated_at)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  )
}
