import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { fmtBytes, loadProjectBundles } from '../lib/aggregate'
import type { ProjectBundle } from '../lib/aggregate'

export default function FootageLibraryPage() {
  const [bundles, setBundles] = useState<ProjectBundle[] | null>(null)
  const [error, setError] = useState('')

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

  const clips = (bundles ?? []).flatMap((b) => b.media.map((asset) => ({ asset, project: b.project })))
  const totalBytes = clips.reduce((sum, c) => sum + (c.asset.size_bytes || 0), 0)

  return (
    <div>
      <div className="page-head">
        <div>
          <h1>Footage Library</h1>
          <p className="page-sub muted">
            Source assets across every production — metadata comes from the suite&apos;s real probe results.
          </p>
        </div>
      </div>

      {error && <p className="error">{error}</p>}

      {!bundles ? (
        <div className="empty-state">
          <p className="muted">Loading footage…</p>
        </div>
      ) : clips.length === 0 ? (
        <div className="empty-state">
          <p>No footage yet.</p>
          <p className="muted">Import clips on a project page — they are copied into INPUT/ and appear here.</p>
        </div>
      ) : (
        <>
          <p className="muted small" style={{ marginTop: 0 }}>
            {clips.length} clip{clips.length === 1 ? '' : 's'} · {fmtBytes(totalBytes)} across {bundles.length} project
            {bundles.length === 1 ? '' : 's'}
          </p>
          <section className="panel">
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
          </section>
          <p className="muted small" style={{ marginTop: 10 }}>
            Thumbnails are not available in this build — media files are not streamed by the API; only probed metadata is shown.
          </p>
        </>
      )}
    </div>
  )
}
