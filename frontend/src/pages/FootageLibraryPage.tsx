import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { fmtBytes, loadProjectBundles } from '../lib/aggregate'
import type { ProjectBundle } from '../lib/aggregate'

type MediaTab = 'all' | 'video' | 'audio' | 'image'

const TABS: { id: MediaTab; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'video', label: 'Video' },
  { id: 'audio', label: 'Audio' },
  { id: 'image', label: 'Image' },
]

export default function FootageLibraryPage() {
  const [bundles, setBundles] = useState<ProjectBundle[] | null>(null)
  const [error, setError] = useState('')
  const [tab, setTab] = useState<MediaTab>('all')
  const [search, setSearch] = useState('')

  const load = useCallback(async () => {
    try {
      setBundles(await loadProjectBundles())
      setError('')
    } catch (e: any) {
      setError(e.message)
    }
  }, [])

  useEffect(() => {
    load()
  }, [load])

  const allClips = useMemo(
    () => (bundles ?? []).flatMap((b) => b.media.map((asset) => ({ asset, project: b.project }))),
    [bundles],
  )
  // Every media asset recorded by the app is imported footage (kind "footage" = video).
  const counts: Record<MediaTab, number> = {
    all: allClips.length,
    video: allClips.length,
    audio: 0,
    image: 0,
  }

  const q = search.trim().toLowerCase()
  const clips = allClips.filter(({ asset, project }) => {
    if (tab === 'audio' || tab === 'image') return false
    if (!q) return true
    return asset.filename.toLowerCase().includes(q) || project.name.toLowerCase().includes(q)
  })

  const totalBytes = allClips.reduce((sum, c) => sum + (c.asset.size_bytes || 0), 0)

  return (
    <div className="media-page">
      <div className="page-head">
        <div>
          <h1>Media Library</h1>
          <p className="page-sub muted">All your footage, audio and assets.</p>
        </div>
      </div>

      {error && <p className="error">{error}</p>}

      <div className="media-toolbar">
        <div className="media-tabs" role="tablist" aria-label="Media type">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={tab === t.id}
              className={`media-tab ${tab === t.id ? 'active' : ''}`}
              onClick={() => setTab(t.id)}
            >
              {t.label} <span className="muted">{counts[t.id]}</span>
            </button>
          ))}
        </div>
        <input
          className="search-input"
          type="search"
          placeholder="Search media…"
          aria-label="Search media"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>

      {!bundles ? (
        <div className="empty-state">
          <p className="muted">Loading media…</p>
        </div>
      ) : tab === 'audio' || tab === 'image' ? (
        <div className="empty-state">
          <p>No {tab} assets in the media library.</p>
          <p className="muted">
            {tab === 'audio'
              ? 'Music tracks are attached per render and stored in each project’s AUDIO/music folder — they are not listed as media records.'
              : 'Only imported video footage is recorded as media assets in this build.'}
          </p>
        </div>
      ) : clips.length === 0 ? (
        <div className="empty-state">
          <p>{allClips.length === 0 ? 'No footage yet.' : 'No media matches your search.'}</p>
          <p className="muted">
            {allClips.length === 0
              ? 'Import clips from a project editor — they are copied into INPUT/ and appear here.'
              : 'Clear the search to see all clips.'}
          </p>
        </div>
      ) : (
        <>
          <p className="muted small" style={{ marginTop: 0 }}>
            {clips.length} clip{clips.length === 1 ? '' : 's'} · {fmtBytes(totalBytes)} across {bundles.length} project
            {bundles.length === 1 ? '' : 's'}
          </p>
          <div className="clip-grid footage-grid">
            {clips.map(({ asset, project }) => (
              <div key={asset.id} className="clip-tile" title={asset.managed_path}>
                <div className="clip-thumb" aria-hidden="true">
                  <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.5">
                    <rect x="3" y="5" width="18" height="14" rx="2" />
                    <path d="M3 9h18M8 5l-2 4M13 5l-2 4M18 5l-2 4" />
                  </svg>
                  <span className="clip-dur">
                    {asset.probe ? `${Number(asset.probe.duration).toFixed(0)}s` : '—'}
                  </span>
                </div>
                <div className="clip-name">{asset.filename}</div>
                <div className="clip-meta">
                  {asset.probe ? `${asset.probe.width}×${asset.probe.height}` : 'no probe'} · {fmtBytes(asset.size_bytes)}
                </div>
                <div className="clip-meta">
                  <Link to={`/projects/${project.id}`} className="inline-link">
                    {project.name}
                  </Link>
                </div>
                {asset.has_audio === false && <span className="badge badge-failed">no audio</span>}
              </div>
            ))}
          </div>
          <p className="muted small" style={{ marginTop: 10 }}>
            Thumbnails are not available in this build — media files are not streamed by the API; only probed metadata
            is shown.
          </p>
        </>
      )}
    </div>
  )
}
