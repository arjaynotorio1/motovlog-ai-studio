import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router-dom'
import { api } from '../api'
import VideoThumb from '../components/VideoThumb'
import ConfirmDialog from '../components/ConfirmDialog'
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
  revisionId?: number | null
  actor?: string
  exported?: boolean
  lifecycle?: string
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
  const [artifactProbe, setArtifactProbe] = useState<Awaited<ReturnType<typeof api.artifactProbe>> | null>(null)
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const [approveDialog, setApproveDialog] = useState<ReviewItem | null>(null)
  const [approveBusy, setApproveBusy] = useState(false)
  const [exportDir, setExportDir] = useState('')
  const [exportBusy, setExportBusy] = useState(false)
  const [exportError, setExportError] = useState('')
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
          const exported = bundle.artifacts.some((a: any) => a.type === 'exported_video' && a.source_artifact_id === final.id)
          const activeJobs = bundle.jobs.filter((j) => j.status === 'queued' || j.status === 'running')
          const lifecycle = exported ? 'Exported'
            : ap?.decision === 'approved' ? 'Approved'
              : ap?.decision === 'rejected' ? 'Changes Requested'
                : activeJobs.some((j) => j.job_type === 'qc_check') ? 'QC'
                  : activeJobs.length > 0 ? (activeJobs[0].status === 'queued' ? 'Queued' : 'Rendering')
                    : 'Ready for Review'
          const item: ReviewItem = {
            bundle,
            finalId: final.id,
            artifact: final,
            createdAt: final.created_at,
            decision: ap?.decision === 'approved' || ap?.decision === 'rejected' ? ap.decision : undefined,
            decisionAt: ap?.created_at,
            notes: ap?.notes,
            revisionId: ap?.revision_id ?? final.revision_id ?? null,
            actor: ap?.actor,
            exported,
            lifecycle,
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
    setArtifactProbe(null)
    const qcArt = latestQcArtifact(selected.bundle.artifacts)
    if (qcArt) api.qcReport(qcArt.id).then(setQcReport)
    else setQcReport(null)
    api.artifactProbe(selected.finalId).then(setArtifactProbe).catch(() => {})
  }, [selected])

  const qcBlockerCount = (() => {
    if (!qcReport) return 0
    const explicit = Array.isArray((qcReport as any).blockers) ? (qcReport as any).blockers.length : 0
    if (explicit > 0) return explicit
    const issues = Array.isArray((qcReport as any).issues) ? (qcReport as any).issues as any[] : []
    return issues.filter((iss) => ['blocker', 'critical', 'error', 'high', 'fail'].includes(String(iss?.severity ?? '').toLowerCase())).length
  })()
  const qcPassed = Boolean(qcReport) && String((qcReport as any)?.status || '').toUpperCase() === 'PASS' && qcBlockerCount === 0

  const captureReviewSnapshot = () => {
    const video = videoRef.current
    if (!video || !video.videoWidth) return
    try {
      const canvas = document.createElement('canvas')
      canvas.width = video.videoWidth
      canvas.height = video.videoHeight
      const ctx = canvas.getContext('2d')
      if (!ctx) return
      ctx.drawImage(video, 0, 0)
      const a = document.createElement('a')
      a.href = canvas.toDataURL('image/png')
      a.download = `${selected?.bundle.project.slug || 'render'}-snapshot.png`
      a.click()
    } catch { /* snapshot best effort */ }
  }

  async function decide(item: ReviewItem, decision: 'approved' | 'rejected') {
    setBusy(item.finalId)
    setError('')
    setNotice('')
    try {
      const note = (notes[item.finalId] ?? '').trim() || undefined
      await api.approve(item.bundle.project.id, item.finalId, decision, note, { revision_id: item.artifact.revision_id ?? null, actor: 'user' })
      setNotice(`${item.bundle.project.name}: artifact ${decision}`)
      setNotes((prev) => ({ ...prev, [item.finalId]: '' }))
      await load()
    } catch (e: any) {
      setError(e.message)
    } finally {
      setBusy('')
    }
  }

  async function confirmApprove() {
    const item = approveDialog
    if (!item) return
    setApproveBusy(true)
    await decide(item, 'approved')
    setApproveBusy(false)
    setApproveDialog(null)
  }

  async function runExport() {
    if (!selected || !exportDir.trim()) return
    setExportBusy(true)
    setExportError('')
    try {
      const res = await api.exportArtifact(selected.bundle.project.id, selected.finalId, exportDir.trim())
      setNotice(`Exported to ${res.destination_path}`)
      setExportDir('')
      await load()
    } catch (e: any) {
      setExportError(e.message || 'Export failed')
    } finally {
      setExportBusy(false)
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

      {error && <p className="error" role="alert">{error}</p>}
      {notice && <p className="notice" role="status" aria-live="polite">{notice}</p>}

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
                    item.lifecycle === 'Exported' || item.decision === 'approved'
                      ? 'chip-green'
                      : item.decision === 'rejected'
                        ? 'chip-red'
                        : 'chip-amber'
                  }`}
                  title={item.lifecycle}
                >
                  {item.lifecycle || 'Ready for Review'}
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
                      <span className={`chip ${selected.lifecycle === 'Exported' || selected.decision === 'approved' ? 'chip-green' : selected.decision === 'rejected' ? 'chip-red' : 'chip-amber'}`}>
                        {selected.lifecycle || 'Ready for Review'}
                      </span>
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
                    ref={videoRef}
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
                <div className="row" style={{ gap: 6, marginTop: 6 }}>
                  <button type="button" className="secondary btn-xs" onClick={() => void videoRef.current?.requestFullscreen?.().catch(() => {})}>Fullscreen</button>
                  <button type="button" className="secondary btn-xs" onClick={captureReviewSnapshot}>Snapshot PNG</button>
                  {!qcReport && <span className="muted small">Run QC before approval</span>}
                  {qcReport && !qcPassed && <span className="error small">QC gate: resolve blockers before approving</span>}
                  {qcPassed && <span className="muted small">QC passed - ready for approval</span>}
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
                        disabled={busy === selected.finalId || !qcPassed}
                        title={qcPassed ? 'Approve this render' : 'Run QC and clear blockers before approving'}
                        onClick={() => setApproveDialog(selected)}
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
                          (() => {
                            const issues = qcReport.issues as any[]
                            const isBlocker = (iss: any) => ['blocker', 'critical', 'error', 'high', 'fail'].includes(String(iss.severity ?? '').toLowerCase())
                            const blockers = issues.filter(isBlocker)
                            const warnings = issues.filter((iss) => !isBlocker(iss))
                            return (
                              <>
                                {blockers.length > 0 && (
                                  <div className="qc-blockers"><strong>Blockers ({blockers.length})</strong>
                                    <ul className="qc-issues">
                                      {blockers.slice(0, 5).map((iss, i) => <li key={i}><b>[{String(iss.severity ?? 'blocker')}]</b> {String(iss.issue ?? iss.message ?? '')}</li>)}
                                    </ul>
                                  </div>
                                )}
                                {warnings.length > 0 && (
                                  <div className="qc-warnings"><strong>Warnings ({warnings.length})</strong>
                                    <ul className="qc-issues">
                                      {warnings.slice(0, 5).map((iss, i) => <li key={i}><b>[{String(iss.severity ?? 'warning')}]</b> {String(iss.issue ?? iss.message ?? '')}</li>)}
                                    </ul>
                                  </div>
                                )}
                              </>
                            )
                          })()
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
                    <span className="set-item-label">Format / codec</span>
                    <span className="set-item-value">{artifactProbe ? `${String(artifactProbe.format_name || 'mp4')} / ${String(artifactProbe.vcodec || '-').toUpperCase()}` : 'MP4'}</span>
                  </div>
                  <div className="set-item">
                    <span className="set-item-label">Resolution / FPS</span>
                    <span className="set-item-value">
                      {artifactProbe?.width ? `${artifactProbe.width} x ${artifactProbe.height} @ ${Number(artifactProbe.fps || 0).toFixed(2)} fps` : videoMeta ? `${videoMeta.width} x ${videoMeta.height}` : '-'}
                    </span>
                  </div>
                  <div className="set-item">
                    <span className="set-item-label">Aspect ratio</span>
                    <span className="set-item-value">
                      {artifactProbe?.width && artifactProbe?.height
                        ? `${(artifactProbe.width / artifactProbe.height).toFixed(3)} (${artifactProbe.width === artifactProbe.height ? 'square' : artifactProbe.height > artifactProbe.width ? 'vertical' : 'landscape'})`
                        : videoMeta ? `${(videoMeta.width / videoMeta.height).toFixed(3)}` : '-'}
                    </span>
                  </div>
                  <div className="set-item">
                    <span className="set-item-label">Runtime</span>
                    <span className="set-item-value">
                      {artifactProbe?.duration_s ? `${Number(artifactProbe.duration_s).toFixed(2)}s` : videoMeta ? `${videoMeta.duration.toFixed(1)}s` : '-'}
                    </span>
                  </div>
                  <div className="set-item">
                    <span className="set-item-label">Audio</span>
                    <span className="set-item-value">{artifactProbe ? (artifactProbe.acodec ? `${artifactProbe.acodec} ${artifactProbe.channels || ''}ch ${artifactProbe.sample_rate || ''}Hz` : 'none') : '-'}</span>
                  </div>
                  <div className="set-item">
                    <span className="set-item-label">Pix fmt / bitrate</span>
                    <span className="set-item-value">{artifactProbe ? `${artifactProbe.pix_fmt || '-'} / ${artifactProbe.bit_rate ? `${Math.round(artifactProbe.bit_rate / 1000)} kbps` : '-'}` : '-'}</span>
                  </div>
                </div>
                {selected.revisionId != null && (
                  <p className="muted small" style={{ marginTop: 6 }}>Revision {selected.revisionId} ? status: <strong>{selected.lifecycle}</strong></p>
                )}
                <div className="export-row">
                  <label className="editor-field" style={{ flex: 1 }}>
                    Export destination folder
                    <input value={exportDir} onChange={(e) => setExportDir(e.target.value)} placeholder="D:\Exports" disabled={selected.decision !== 'approved'} />
                  </label>
                  <button type="button" className="btn-primary" disabled={selected.decision !== 'approved' || !exportDir.trim() || exportBusy} onClick={() => void runExport()}>
                    {exportBusy ? 'Exporting?' : selected.exported ? 'Export again' : 'Export to folder'}
                  </button>
                </div>
                {selected.decision !== 'approved' && <p className="muted small">Approve the render first to enable folder export.</p>}
                {exportError && <p className="error small" role="alert">{exportError}</p>}
                {selected.decision === 'rejected' && (
                  <p className="small"><Link className="nle-banner-link" to={`/projects/${selected.bundle.project.id}?review_notes=${encodeURIComponent(selected.notes || '')}`}>Open in editor with review notes ?</Link></p>
                )}
                <p className="muted small" style={{ marginTop: 8 }}>
                  Publishing stays opt-in and goes through the n8n workflow.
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
      {approveDialog && (
        <ConfirmDialog
          title={`Approve & export '${approveDialog.bundle.project.name}'?`}
          message={
            <p>
              This approves the latest render{approveDialog.revisionId != null ? ` (revision ${approveDialog.revisionId})` : ''} for
              {' '}export/publishing. It records the decision, revision, actor and time against the artifact.
            </p>
          }
          confirmLabel="Approve render"
          busy={approveBusy}
          error={error}
          onConfirm={() => void confirmApprove()}
          onCancel={() => { if (!approveBusy) setApproveDialog(null) }}
        />
      )}
    </div>
  )
}
