import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../api'
import type { Project } from '../api'

export default function ProjectsPage() {
  const [projects, setProjects] = useState<Project[]>([])
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [name, setName] = useState('')
  const [platform, setPlatform] = useState('instagram_reels')
  const [duration, setDuration] = useState(45)

  async function refresh() {
    try {
      const body = await api.listProjects()
      setProjects(body.projects)
      setError('')
    } catch (e: any) {
      setError(e.message)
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
      await refresh()
    } catch (e: any) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div>
      <h1>Projects</h1>
      {error && <p className="error">{error}</p>}
      <form className="card row" onSubmit={create}>
        <input
          placeholder="Project name (e.g. Los Banos Night Ride)"
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
        <select value={platform} onChange={(e) => setPlatform(e.target.value)}>
          <option value="instagram_reels">Instagram Reels</option>
          <option value="youtube_shorts">YouTube Shorts</option>
          <option value="tiktok">TikTok</option>
        </select>
        <input
          type="number"
          min={5}
          max={90}
          value={duration}
          onChange={(e) => setDuration(Number(e.target.value))}
          title="Target duration (seconds)"
        />
        <button disabled={busy || !name.trim()}>{busy ? 'Creating…' : 'Create project'}</button>
      </form>

      {projects.length === 0 ? (
        <p className="muted">No projects yet. Create one above.</p>
      ) : (
        <div className="grid">
          {projects.map((p) => (
            <Link key={p.id} to={`/projects/${p.id}`} className="card project-card">
              <h3>{p.name}</h3>
              <p className="muted">
                {p.platform} · {p.duration_s}s target
              </p>
              <p className="muted mono">{p.root_path}</p>
              <span className={`badge badge-${p.status}`}>{p.status}</span>
            </Link>
          ))}
        </div>
      )}
    </div>
  )
}
