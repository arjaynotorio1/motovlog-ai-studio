import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { api } from '../api'
import VideoThumb from '../components/VideoThumb'
import PublishPanel from './PublishPanel'
import { fmtBytes, fmtDate, latestApproval, latestFinal, loadProjectBundles } from '../lib/aggregate'
import type { ProjectBundle } from '../lib/aggregate'
import type { Artifact } from '../api'

interface ReviewItem {
  bundle: ProjectBundle
  finalId: string
  artifact: Artifact
  createdAt: string
  decision?: 'approved' | 'rejected'
  decisionAt?: string
  notes?: string | null
}

function latestQcArtifact(artifacts: Artifact[]): Artifact | undefined {
  return [...artifacts]
    .filter((a) => a.type === 'qc_report')
    .sort((a, b) => b.created_at.localeCompare(a.created_at))[0]
}

export default function ApprovalsPage() {
  const [params] = useSearchParams()
  const [bundles, setBundles] = useState<ProjectBundle[] | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [notes, setNotes] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState('')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [qcReport, setQcReport] = useState<Record<string, unknown> | null>(null)
  const [qcPending, setQcPending] = useState(false)
  const [videoMeta, setVideoMeta] = useState<{ width: number; height: number; duration: number } | null>(null)
  const pollRef = useRef<number | null>(null)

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
    return () => {
      if (pollRef.current) window.clearInterval(pollRef.current)
    }
  }, [load])

  const items: ReviewItem[] = useMemo(
    () =>
      (bundles ?? [])
        .flatMap((bundle) => {
          const final = latestFinal(bundle.artifacts)
          if (!final) return []
          const ap = latestApproval(bundle.approvals, final.id)
          const item: ReviewItem = {
            bundle,
            finalId: final.id,
            artifact: final,
            createdAt: final.created_at,
            decision: ap?.decision === 'approved' || ap?.decision === 'rejected' ? ap.decision : undefined,
            decisionAt: ap?.created_at,
            notes: ap?.notes,
          }
          return [item]
        })
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
    [bundles],
  )

  useEffect(() => {
    if (items.length === 0) {
      setSelectedId(null)
      return
    }
    if (selectedId && items.some((i) => i.finalId === selectedId)) return
    const wanted = params.get('project')
    const byParam = wanted ? items.find((i) => i.bundle.project.id === wanted) : undefined
    const pending = items.find((i) => !i.decision)
    setSelectedId((byParam ?? pending ?? items[0]).finalId)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [items, params])

  const selected = items.find((i) => i.finalId === selectedId) ?? null

  useEffect(() => {
    setVideoMeta(null)
    if (!selected) {
      setQcReport(null)
      return
    }
    const qcArt = latestQcArtifact(selected.bundle.artifacts)
    if (qcArt) api.qcReport(qcArt.id).then(setQcReport)
    else setQcReport(null)
  }, [selected])

  async function decide(item: ReviewItem, decision: 'approved' | 'rejected') {
    setBusy(item.finalId)
    setError('')
    setNotice('')
    try {
      const note = (notes[item.finalId] ?? '').trim() || undefined
      await api.approve(item.bundle.project.id, item.finalId, decision, note)
      setNotice(`${item.bundle.project.name}: artifact ${decision}`)
      setNotes((prev) => ({ ...prev, [item.finalId]: '' }))
      await load()
    } catch (e: any) {
      setError(e.message)
    } finally {
      setBusy('')
    }
  }

  async function runQc(item: ReviewItem) {
    setBusy(item.finalId)
    setError('')
    setNotice('')
    try {
      await api.createJob(item.bundle.project.id, {
        job_type: 'qc_check',
        options: { artifact_id: item.finalId },
      })
      setQcPending(true)
      let ticks = 0
      if (pollRef.current) window.clearInterval(pollRef.current)
      pollRef.current = window.setInterval(async () => {
        ticks += 1
        await load()
        if (ticks >= 8) {
          if (pollRef.current) window.clearInterval(pollRef.current)
          pollRef.current = null
          setQcPending(false)
        }
      }, 2500)
    } catch (e: any) {
      setError(e.message)
    } finally {
      setBusy('')
    }
  }

  useEffect(() => {
    if (!qcPending || !selected) return
    if (latestQcArtifact(selected.bundle.artifacts)) {
      setQcPending(false)
      if (pollRef.current) window.clearInterval(pollRef.current)
      pollRef.current = null
    }
  }, [bundles, qcPending, selected])

  const pendingCount = items.filter((i) => !i.decision).length

  return (
    <div className="rx-page">
      <div className="page-head">
        <div>
          <h1>Review &amp; Export</h1>
          <p className="page-sub muted">Preview, approve and export your final video.</p>
        </div>
      </div>

      {error && <p className="error">{error}</p>}
      {notice && <p className="notice">{notice}</p>}

      {!bundles ? (
        <div className="empty-state">
          <p className="muted">Loading review queue…</p>
        </div>
      ) : items.length === 0 ? (
        <div className="empty-state">
          <p>Nothing to review yet.</p>
          <p className="muted">
            Open a project in the editor and choose “Render preview” — the latest final appears here for approval and
            export.
          </p>
        </div>
      ) : (
        <div className="rx-layout">
          <aside className="rx-list" aria-label="Renders awaiting review">
            <div className="panel-title rx-list-title">
              Renders · {pendingCount} awaiting review
            </div>
            {items.map((item) => (
              <button
                key={item.finalId}
                type="button"
                className={`rx-item ${item.finalId === selectedId ? 'active' : ''}`}
                onClick={() => setSelectedId(item.finalId)}
              >
                <span className="rx-item-thumb">
                  <VideoThumb className="rx-item-thumb-canvas" src={`/api/artifacts/${item.finalId}/preview`} />
                </span>
                <span className="rx-item-main">
                  <span className="rx-item-name">{item.bundle.project.name}</span>
                  <span className="muted small">{fmtDate(item.createdAt)}</span>
                </span>
                <span
                  className={`chip ${
                    item.decision === 'approved'
                      ? 'chip-green'
                      : item.decision === 'rejected'
                        ? 'chip-red'
                        : 'chip-amber'
                  }`}
                >
                  {item.decision === 'approved'
                    ? 'Approved'
                    : item.decision === 'rejected'
                      ? 'Changes'
                      : 'Review'}
                </span>
              </button>
            ))}
          </aside>

          {selected && (
            <div className="rx-main">
              <section className="panel rx-preview-panel">
                <div className="rx-preview-head">
                  <div>
                    <div className="rx-title-row">
                      <span className="rx-title">{selected.bundle.project.name}</span>
                      {selected.decision ? (
                        <span className={`chip ${selected.decision === 'approved' ? 'chip-green' : 'chip-red'}`}>
                          {selected.decision === 'approved' ? 'Approved' : 'Changes requested'}
                        </span>
                      ) : (
                        <span className="chip chip-amber">Ready for review</span>
                      )}
                    </div>
                    <p className="muted small rx-sub">
                      latest final {fmtDate(selected.createdAt)} · {fmtBytes(selected.artifact.size_bytes)} ·{' '}
                      <Link to={`/projects/${selected.bundle.project.id}`} className="inline-link">
                        Open in editor
                      </Link>
                    </p>
                  </div>
                </div>

                <div className="rx-video-frame">
                  <video
                    key={selected.finalId}
                    controls
                    preload="metadata"
                    aria-label={`Preview of ${selected.bundle.project.name} latest final`}
                    src={`/api/artifacts/${selected.finalId}/preview`}
                    onLoadedMetadata={(e) => {
                      const v = e.currentTarget
                      setVideoMeta({ width: v.videoWidth, height: v.videoHeight, duration: v.duration })
                    }}
                  />
                </div>

                {selected.decision && selected.decisionAt && (
                  <p className="muted small" style={{ margin: '8px 0 0' }}>
                    decided {fmtDate(selected.decisionAt)}
                    {selected.notes ? ` — “${selected.notes}”` : ''}
                  </p>
                )}

                {!selected.decision && (
                  <>
                    <input
                      className="review-notes rx-notes"
                      placeholder="Review notes (optional — attached to your decision)"
                      aria-label={`Review notes for ${selected.bundle.project.name}`}
                      value={notes[selected.finalId] ?? ''}
                      onChange={(e) => setNotes((prev) => ({ ...prev, [selected.finalId]: e.target.value }))}
                    />
                    <div className="row rx-actions">
                      <button
                        type="button"
                        className="btn-danger-outline"
                        disabled={busy === selected.finalId}
                        onClick={() => decide(selected, 'rejected')}
                      >
                        Request Changes
                      </button>
                      <button
                        type="button"
                        className="btn-primary"
                        disabled={busy === selected.finalId}
                        onClick={() => decide(selected, 'approved')}
                      >
                        Approve &amp; Export
                      </button>
                    </div>
                  </>
                )}

                <div className="rx-qc">
                  <div className="rx-qc-head">
                    <span className="panel-title">Validation checklist</span>
                    {qcReport ? (
                      <span
                        className={`badge badge-${qcReport.status === 'PASS' ? 'succeeded' : 'failed'}`}
                      >
                        {String(qcReport.status)}
                      </span>
                    ) : (
                      <span className="muted small">Not measured yet</span>
                    )}
                  </div>
                  {qcReport ? (
                    <div className="rx-qc-grid">
                      <div className="rx-qc-rows">
                        {[
                          ['Editing', qcReport.editing_score],
                          ['Visual', qcReport.visual_score],
                          ['Audio', qcReport.audio_score],
                          ['Technical', qcReport.technical_score],
                        ].map(([label, score]) => (
                          <div key={String(label)} className="rx-qc-row">
                            <span>{String(label)}</span>
                            <span className="rx-qc-score">{score != null ? String(score) : '—'}</span>
                          </div>
                        ))}
                      </div>
                      <div className="rx-qc-side">
                        <div className="rx-qc-overall">
                          <span className="qc-score-big">{String(qcReport.overall_score ?? '—')}</span>
                          <span className="muted small"> / 100</span>
                        </div>
                        {Array.isArray(qcReport.issues) && qcReport.issues.length > 0 ? (
                          <ul className="qc-issues">
                            {(qcReport.issues as any[]).slice(0, 5).map((iss, i) => (
                              <li key={i}>
                                <b>[{String(iss.severity ?? 'info')}]</b>{' '}
                                {String(iss.issue ?? iss.message ?? '')}
                              </li>
                            ))}
                          </ul>
                        ) : (
                          <p className="muted small" style={{ margin: '6px 0 0' }}>
                            No measured issues reported.
                          </p>
                        )}
                      </div>
                    </div>
                  ) : (
                    <div className="rx-qc-empty">
                      <p className="muted small" style={{ margin: '0 0 8px' }}>
                        No measured QC report for this project yet. The fast render path skips QC by design.
                      </p>
                      <button
                        type="button"
                        className="secondary"
                        disabled={busy === selected.finalId || qcPending}
                        onClick={() => runQc(selected)}
                      >
                        {qcPending ? 'Measuring…' : 'Run QC check'}
                      </button>
                    </div>
                  )}
                  {qcReport && (
                    <p className="muted small" style={{ marginTop: 8 }}>
                      Measured half of QC only — composition, hook and taste stay a human call. Run another QC check
                      after re-rendering.
                    </p>
                  )}
                </div>
              </section>

              <section className="panel rx-export-panel">
                <div className="panel-head">
                  <span className="panel-title">Export options</span>
                </div>
                <div className="rx-export-grid">
                  <div className="set-item">
                    <span className="set-item-label">Format</span>
                    <span className="set-item-value">MP4 (H.264)</span>
                  </div>
                  <div className="set-item">
                    <span className="set-item-label">Resolution</span>
                    <span className="set-item-value">
                      {videoMeta ? `${videoMeta.width} × ${videoMeta.height}` : '—'}
                    </span>
                  </div>
                  <div className="set-item">
                    <span className="set-item-label">Aspect ratio</span>
                    <span className="set-item-value">
                      {videoMeta
                        ? videoMeta.height > videoMeta.width
                          ? '9:16 (Vertical)'
                          : '16:9 (Landscape)'
                        : '—'}
                    </span>
                  </div>
                  <div className="set-item">
                    <span className="set-item-label">Runtime</span>
                    <span className="set-item-value">
                      {videoMeta ? `${videoMeta.duration.toFixed(1)}s` : '—'}
                    </span>
                  </div>
                </div>
                <p className="muted small" style={{ marginTop: 8 }}>
                  Final export requires an approved artifact. Publishing stays opt-in and goes through the n8n
                  workflow.
                </p>
                <PublishPanel
                  projectId={selected.bundle.project.id}
                  latestFinalId={selected.finalId}
                />
              </section>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
