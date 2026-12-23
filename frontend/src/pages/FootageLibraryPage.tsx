import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../api'
import type { MediaAsset } from '../api'
import ConfirmDialog from '../components/ConfirmDialog'
import { fmtBytes, fmtDate } from '../lib/aggregate'

type MediaTab = 'all' | 'video' | 'audio' | 'image'

const TABS: { id: MediaTab; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'video', label: 'Video' },
  { id: 'audio', label: 'Audio' },
  { id: 'image', label: 'Image' },
]

const PAGE_SIZE = 24

interface ClipRow {
  asset: MediaAsset
  project: { id: string; name: string; platform?: string }
}

interface Facets {
  codecs: string[]
  resolutions: string[]
  projects: { id: string; name: string }[]
  missing: number
  linked: number
  copy: number
}

const EMPTY_FACETS: Facets = { codecs: [], resolutions: [], projects: [], missing: 0, linked: 0, copy: 0 }

export default function FootageLibraryPage() {
  const [items, setItems] = useState<ClipRow[]>([])
  const [total, setTotal] = useState(0)
  const [facets, setFacets] = useState<Facets>(EMPTY_FACETS)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [tab, setTab] = useState<MediaTab>('all')
  const [search, setSearch] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [projectFilter, setProjectFilter] = useState('all')
  const [codecFilter, setCodecFilter] = useState('all')
  const [resolutionFilter, setResolutionFilter] = useState('all')
  const [sourceFilter, setSourceFilter] = useState('all')
  const [missingOnly, setMissingOnly] = useState(false)
  const [minDur, setMinDur] = useState('')
  const [maxDur, setMaxDur] = useState('')
  const [details, setDetails] = useState<ClipRow | null>(null)
  const [pendingRemove, setPendingRemove] = useState<ClipRow | null>(null)
  const [removeBusy, setRemoveBusy] = useState(false)
  const [removeError, setRemoveError] = useState('')
  const [relinkAsset, setRelinkAsset] = useState<ClipRow | null>(null)
  const [relinkPath, setRelinkPath] = useState('')
  const [relinkCheck, setRelinkCheck] = useState<Awaited<ReturnType<typeof api.validateRelink>> | null>(null)
  const [relinkError, setRelinkError] = useState('')
  const [relinkBusy, setRelinkBusy] = useState(false)
  const [addToProject, setAddToProject] = useState('')
  const [scanTick, setScanTick] = useState(0)
  const reqRef = useRef(0)

  useEffect(() => {
    const t = window.setTimeout(() => setDebouncedSearch(search.trim()), 220)
    return () => window.clearTimeout(t)
  }, [search])

  const query = useMemo(() => ({
    project_id: projectFilter !== 'all' ? projectFilter : undefined,
    q: debouncedSearch || undefined,
    codec: codecFilter !== 'all' ? codecFilter : undefined,
    resolution: resolutionFilter !== 'all' ? resolutionFilter : undefined,
    source: sourceFilter !== 'all' ? sourceFilter : undefined,
    missing_only: missingOnly || undefined,
    min_duration: minDur.trim() !== '' && Number.isFinite(Number(minDur)) ? Number(minDur) : undefined,
    max_duration: maxDur.trim() !== '' && Number.isFinite(Number(maxDur)) ? Number(maxDur) : undefined,
    limit: PAGE_SIZE,
  }), [projectFilter, debouncedSearch, codecFilter, resolutionFilter, sourceFilter, missingOnly, minDur, maxDur])

  const load = useCallback(async (append = false) => {
    const reqId = ++reqRef.current
    if (append) setLoadingMore(true)
    else setLoading(true)
    try {
      const offset = append ? items.length : 0
      const res = await api.mediaLibrary({ ...query, offset })
      if (reqId !== reqRef.current) return
      setTotal(res.total)
      setFacets(res.facets)
      setItems((prev) => (append ? [...prev, ...res.items] : res.items))
      setError('')
    } catch (e: any) {
      if (reqId === reqRef.current) setError(e.message || 'Could not load media')
    } finally {
      if (reqId === reqRef.current) {
        setLoading(false)
        setLoadingMore(false)
      }
    }
  }, [items.length, query])

  const refresh = useCallback(async () => {
    try {
      await api.scanMediaAvailability()
    } catch {
      /* keep current state */
    }
    reqRef.current += 1
    try {
      const res = await api.mediaLibrary({ ...query, offset: 0 })
      setTotal(res.total)
      setFacets(res.facets)
      setItems(res.items)
      setError('')
    } catch (e: any) {
      setError(e.message || 'Could not load media')
    }
  }, [query])

  useEffect(() => {
    setItems([])
    const t = window.setTimeout(() => { void load(false) }, 30)
    return () => window.clearTimeout(t)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [query])

  useEffect(() => {
    const t = window.setInterval(() => setScanTick((v) => v + 1), 20000)
    return () => window.clearInterval(t)
  }, [])

  useEffect(() => {
    if (scanTick === 0) return
    void refresh()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scanTick])

  const counts: Record<MediaTab, number> = {
    all: total,
    video: total,
    audio: 0,
    image: 0,
  }

  const filteredBytes = items.reduce((sum, c) => sum + (c.asset.size_bytes || 0), 0)
  const hasActiveFilters = projectFilter !== 'all' || codecFilter !== 'all' || resolutionFilter !== 'all' ||
    sourceFilter !== 'all' || missingOnly || minDur.trim() !== '' || maxDur.trim() !== '' || search.trim() !== ''

  const clearFilters = () => {
    setProjectFilter('all')
    setCodecFilter('all')
    setResolutionFilter('all')
    setSourceFilter('all')
    setMissingOnly(false)
    setMinDur('')
    setMaxDur('')
    setSearch('')
  }

  const startRelink = (row: ClipRow) => {
    setRelinkAsset(row)
    setRelinkPath('')
    setRelinkCheck(null)
    setRelinkError('')
  }

  const checkRelink = async () => {
    if (!relinkAsset || !relinkPath.trim()) return
    setRelinkBusy(true)
    setRelinkError('')
    try {
      setRelinkCheck(await api.validateRelink(relinkAsset.project.id, relinkAsset.asset.id, relinkPath.trim()))
    } catch (e: any) {
      setRelinkCheck(null)
      setRelinkError(e.message || 'Validation failed')
    } finally {
      setRelinkBusy(false)
    }
  }

  const confirmRelink = async () => {
    if (!relinkAsset || !relinkCheck?.matches) return
    setRelinkBusy(true)
    setRelinkError('')
    try {
      await api.relinkMedia(relinkAsset.project.id, relinkAsset.asset.id, relinkPath.trim())
      setNotice(`Relinked '${relinkAsset.asset.filename}' - timeline references kept.`)
      setRelinkAsset(null)
      setRelinkCheck(null)
      await refresh()
    } catch (e: any) {
      setRelinkError(e.message || 'Relink failed')
    } finally {
      setRelinkBusy(false)
    }
  }

  const confirmRemove = async () => {
    if (!pendingRemove) return
    setRemoveBusy(true)
    setRemoveError('')
    try {
      const kept = pendingRemove.asset.storage_mode === 'linked'
      await api.deleteMedia(pendingRemove.project.id, pendingRemove.asset.id)
      setPendingRemove(null)
      setNotice(kept
        ? `Removed reference to '${pendingRemove.asset.filename}'. The original file was not touched.`
        : `Deleted uploaded copy '${pendingRemove.asset.filename}'.`)
      await refresh()
    } catch (e: any) {
      setRemoveError(e.message || 'Remove failed')
    } finally {
      setRemoveBusy(false)
    }
  }

  const addToTargetProject = async (row: ClipRow) => {
    if (!addToProject || addToProject === row.project.id) return
    try {
      await api.importMedia(addToProject, row.asset.managed_path)
      setNotice(`Linked '${row.asset.filename}' into the selected project (no copy).`)
      setAddToProject('')
      await refresh()
    } catch (e: any) {
      setError(e.message)
    }
  }

  return (
    <div className="media-page">
      <div className="page-head">
        <div>
          <h1>Media Library</h1>
          <p className="page-sub muted">All linked and uploaded footage across projects - paginated on demand.</p>
        </div>
        <button className="secondary" onClick={() => { setScanTick((v) => v + 1); setNotice('Re-checked media availability.') }}>
          Refresh availability
        </button>
      </div>

      {error && <p className="error" role="alert">{error}</p>}
      {notice && <p className="notice" role="status" aria-live="polite">{notice}</p>}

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
          placeholder="Search filename, project, path, codec or resolution..."
          aria-label="Search media"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>

      <div className="filter-bar media-filters">
        <select aria-label="Filter by project" value={projectFilter} onChange={(e) => setProjectFilter(e.target.value)}>
          <option value="all">All projects</option>
          {facets.projects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
        </select>
        <select aria-label="Filter by codec" value={codecFilter} onChange={(e) => setCodecFilter(e.target.value)}>
          <option value="all">All codecs</option>
          {facets.codecs.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
        <select aria-label="Filter by resolution" value={resolutionFilter} onChange={(e) => setResolutionFilter(e.target.value)}>
          <option value="all">All resolutions</option>
          {facets.resolutions.map((r) => <option key={r} value={r}>{r}</option>)}
        </select>
        <select aria-label="Filter by source mode" value={sourceFilter} onChange={(e) => setSourceFilter(e.target.value)}>
          <option value="all">Linked + uploaded</option>
          <option value="linked">Linked originals ({facets.linked})</option>
          <option value="copy">Uploaded copies ({facets.copy})</option>
        </select>
        <label className="check media-check">
          <input type="checkbox" checked={missingOnly} onChange={(e) => setMissingOnly(e.target.checked)} />
          Missing / offline only ({facets.missing})
        </label>
        <label className="media-dur-filter">Min duration (s)
          <input type="number" min={0} value={minDur} onChange={(e) => setMinDur(e.target.value)} placeholder="0" />
        </label>
        <label className="media-dur-filter">Max duration (s)
          <input type="number" min={0} value={maxDur} onChange={(e) => setMaxDur(e.target.value)} placeholder="any" />
        </label>
        {hasActiveFilters && (
          <button type="button" className="secondary btn-xs" onClick={clearFilters}>Clear filters</button>
        )}
      </div>

      {tab === 'audio' || tab === 'image' ? (
        <div className="empty-state">
          <p>No {tab} assets in the media library.</p>
          <p className="muted">
            {tab === 'audio'
              ? 'Music tracks are stored per project in AUDIO/music (or linked in place via Link Music File) and are not media records.'
              : 'Only video footage is recorded as a media asset in this build.'}
          </p>
        </div>
      ) : loading && items.length === 0 ? (
        <div className="empty-state"><p className="muted">Loading media...</p></div>
      ) : items.length === 0 ? (
        <div className="empty-state">
          <p>{hasActiveFilters ? 'No media matches your filters.' : 'No footage yet.'}</p>
          <p className="muted">
            {hasActiveFilters ? 'Clear one or more filters to see more clips.' : 'Link or upload clips from a project editor.'}
          </p>
          {hasActiveFilters && <button type="button" className="secondary" onClick={clearFilters}>Clear filters</button>}
        </div>
      ) : (
        <>
          <p className="muted small" style={{ marginTop: 0 }}>
            Showing {items.length} of {total} clip{total === 1 ? '' : 's'} - {fmtBytes(filteredBytes)} loaded across{' '}
            {new Set(items.map((c) => c.project.id)).size} project(s)
            {loading && ' - refreshing...'}
          </p>
          <div className="clip-grid footage-grid" aria-busy={loading}>
            {items.map(({ asset, project }) => {
              const probe = asset.probe || {}
              return (
                <div key={asset.id} className={`clip-tile library-tile${asset.missing ? ' missing' : ''}`}>
                  <div className="library-thumb">
                    {asset.missing ? (
                      <span className="nle-missing-label">Original missing</span>
                    ) : (
                      <img
                        src={`${api.mediaThumbUrl(project.id, asset.id, 1)}&v=${encodeURIComponent(asset.managed_path)}`}
                        alt=""
                        loading="lazy"
                      />
                    )}
                    <span className="clip-dur">{probe.duration ? `${Number(probe.duration).toFixed(1)}s` : '-'}</span>
                    <span className={`nle-src-badge ${asset.linked ? 'linked' : 'copy'}`}>{asset.linked ? 'LINKED' : 'UPLOAD'}</span>
                  </div>
                  <div className="library-name" title={asset.managed_path}>{asset.filename}</div>
                  <div className="clip-meta">
                    {probe.width ? `${probe.width}x${probe.height}` : 'no probe'} - {probe.vcodec ? String(probe.vcodec).toUpperCase() : '?'} - {probe.fps ? `${Number(probe.fps).toFixed(0)}fps` : '-'} - {asset.has_audio ? 'audio' : 'no audio'}
                  </div>
                  <div className="clip-meta">
                    {fmtBytes(asset.size_bytes)} - <Link to={`/projects/${project.id}`} className="inline-link">{project.name}</Link> - {fmtDate(asset.created_at)}
                  </div>
                  {asset.missing && <div className="library-missing-path">{asset.managed_path}</div>}
                  <div className="library-actions">
                    <button type="button" className="btn-xs secondary" onClick={() => setDetails({ asset, project })}>Details</button>
                    <Link to={`/projects/${project.id}`} className="btn-xs secondary">Open project</Link>
                    {asset.missing && <button type="button" className="btn-xs secondary" onClick={() => startRelink({ asset, project })}>Relink</button>}
                    <button type="button" className="btn-xs secondary" onClick={() => api.revealMedia(project.id, asset.id).catch((e) => setError(e.message))}>Reveal source</button>
                    <button type="button" className="btn-xs btn-danger-outline" onClick={() => { setRemoveError(''); setPendingRemove({ asset, project }) }}>
                      {asset.storage_mode === 'linked' ? 'Remove reference' : 'Delete copy'}
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
          {items.length < total && (
            <div className="row" style={{ justifyContent: 'center', marginTop: 14, gap: 8 }}>
              <button type="button" className="btn-primary" disabled={loadingMore} onClick={() => void load(true)}>
                {loadingMore ? 'Loading more...' : `Load more (${total - items.length} remaining)`}
              </button>
            </div>
          )}
        </>
      )}

      {details && (
        <div className="modal-overlay" role="dialog" aria-modal="true" aria-label="Media details" onMouseDown={(e) => { if (e.target === e.currentTarget) setDetails(null) }}>
          <div className="modal-card library-modal">
            <div className="modal-title">{details.asset.filename}</div>
            <div className="modal-body">
              <dl className="library-detail-grid">
                <dt>Project</dt><dd><Link to={`/projects/${details.project.id}`} className="inline-link">{details.project.name}</Link></dd>
                <dt>Source</dt><dd>{details.asset.linked ? 'Linked original (in place)' : 'Uploaded project copy'}</dd>
                <dt>Status</dt><dd>{details.asset.missing ? 'Missing / offline' : 'Available'}</dd>
                <dt>Absolute path</dt><dd className="mono">{details.asset.managed_path}</dd>
                <dt>Size</dt><dd>{fmtBytes(details.asset.size_bytes)}</dd>
                <dt>Duration</dt><dd>{details.asset.probe?.duration ? `${Number(details.asset.probe.duration).toFixed(2)} s` : '-'}</dd>
                <dt>Resolution</dt><dd>{details.asset.probe?.width ? `${details.asset.probe.width} x ${details.asset.probe.height}` : '-'}</dd>
                <dt>Codec / pixel format</dt><dd>{String(details.asset.probe?.vcodec || '-')} - {String(details.asset.probe?.pix_fmt || '-')}</dd>
                <dt>Frame rate</dt><dd>{details.asset.probe?.fps ? `${Number(details.asset.probe.fps).toFixed(2)} fps` : '-'}</dd>
                <dt>Audio</dt><dd>{details.asset.has_audio ? `${String(details.asset.probe?.acodec || 'audio')} - ${String(details.asset.probe?.channels || '?')} ch - ${String(details.asset.probe?.sample_rate || '?')} Hz` : 'No audio track'}</dd>
                <dt>Fingerprint</dt><dd className="mono">{details.asset.fingerprint || '-'}</dd>
                <dt>Cache</dt><dd>Thumbnails / waveform / proxy live in the app cache, keyed by source path + file stamp + settings</dd>
                <dt>Added</dt><dd>{fmtDate(details.asset.created_at)}</dd>
              </dl>
              {!details.asset.missing && details.project.id !== addToProject && facets.projects.length > 1 && (
                <div className="row" style={{ gap: 6, marginTop: 10 }}>
                  <select aria-label="Add to project" value={addToProject} onChange={(e) => setAddToProject(e.target.value)}>
                    <option value="">Add to another project...</option>
                    {facets.projects.filter((b) => b.id !== details.project.id).map((b) => (
                      <option key={b.id} value={b.id}>{b.name}</option>
                    ))}
                  </select>
                  <button type="button" className="secondary btn-xs" disabled={!addToProject} onClick={() => void addToTargetProject(details)}>Link here</button>
                </div>
              )}
            </div>
            <div className="row modal-actions">
              <button type="button" className="secondary" onClick={() => setDetails(null)}>Close</button>
            </div>
          </div>
        </div>
      )}

      {relinkAsset && (
        <div className="modal-overlay" role="dialog" aria-modal="true" aria-label="Relink media" onMouseDown={(e) => { if (e.target === e.currentTarget && !relinkBusy) setRelinkAsset(null) }}>
          <div className="modal-card">
            <div className="modal-title">Relink '{relinkAsset.asset.filename}'</div>
            <div className="modal-body">
              <p className="muted small">Previously registered location:</p>
              <code className="nle-relink-old">{relinkAsset.asset.managed_path}</code>
              <input
                className="nle-relink-input"
                placeholder="D:\Footage\new-location.mp4"
                value={relinkPath}
                onChange={(e) => { setRelinkPath(e.target.value); setRelinkCheck(null) }}
                aria-label="New path to the original video"
              />
              {relinkError && <p className="error" role="alert">{relinkError}</p>}
              {relinkCheck && (
                <div className={`library-compare ${relinkCheck.matches ? 'ok' : 'bad'}`}>
                  <strong>{relinkCheck.matches ? 'Replacement matches the registered clip.' : 'Replacement does NOT match:'}</strong>
                  {!relinkCheck.matches && <ul>{relinkCheck.mismatches.map((m) => <li key={m}>{m}</li>)}</ul>}
                  <table>
                    <thead><tr><th></th><th>Registered</th><th>New file</th></tr></thead>
                    <tbody>
                      <tr><td>Duration</td><td>{String(relinkCheck.old.duration ?? '-')}s</td><td>{String(relinkCheck.new.duration ?? '-')}s</td></tr>
                      <tr><td>Resolution</td><td>{relinkCheck.old.width}x{relinkCheck.old.height}</td><td>{relinkCheck.new.width}x{relinkCheck.new.height}</td></tr>
                      <tr><td>Codec</td><td>{relinkCheck.old.vcodec || '-'}</td><td>{relinkCheck.new.vcodec || '-'}</td></tr>
                      <tr><td>Size</td><td>{fmtBytes(relinkCheck.old.size_bytes)}</td><td>{fmtBytes(relinkCheck.new.size_bytes)}</td></tr>
                    </tbody>
                  </table>
                </div>
              )}
            </div>
            <div className="row modal-actions">
              <button type="button" className="secondary" disabled={relinkBusy || !relinkPath.trim()} onClick={() => void checkRelink()}>Check replacement</button>
              <button type="button" className="btn-primary" disabled={relinkBusy || !relinkCheck?.matches} onClick={() => void confirmRelink()}>{relinkBusy ? 'Working...' : 'Relink'}</button>
              <button type="button" className="secondary" disabled={relinkBusy} onClick={() => setRelinkAsset(null)}>Cancel</button>
            </div>
          </div>
        </div>
      )}

      {pendingRemove && (
        <ConfirmDialog
          title={pendingRemove.asset.storage_mode === 'linked' ? `Remove reference to '${pendingRemove.asset.filename}'?` : `Delete uploaded copy '${pendingRemove.asset.filename}'?`}
          message={
            pendingRemove.asset.storage_mode === 'linked'
              ? <p>This removes the asset record and its timeline clips from this project. The original file is never deleted or modified:</p>
              : <p>This deletes the uploaded copy stored inside this project and removes its timeline clips.</p>
          }
          confirmLabel={pendingRemove.asset.storage_mode === 'linked' ? 'Remove reference' : 'Delete copy'}
          busy={removeBusy}
          error={removeError}
          onConfirm={confirmRemove}
          onCancel={() => setPendingRemove(null)}
        >
          {pendingRemove.asset.storage_mode === 'linked' && <code className="nle-relink-old">{pendingRemove.asset.managed_path}</code>}
        </ConfirmDialog>
      )}
    </div>
  )
}
