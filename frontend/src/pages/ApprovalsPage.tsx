import { useCallback, useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../api'
import VideoThumb from '../components/VideoThumb'
import { fmtDate, latestApproval, latestFinal, loadProjectBundles } from '../lib/aggregate'
import type { ProjectBundle } from '../lib/aggregate'

interface ReviewItem {
  bundle: ProjectBundle
  finalId: string
  artifactPath: string
  createdAt: string
  decision?: 'approved' | 'rejected'
  decisionAt?: string
  notes?: string | null
}

export default function ApprovalsPage() {
  const [bundles, setBundles] = useState<ProjectBundle[] | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [notes, setNotes] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState('')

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

  const items: ReviewItem[] = (bundles ?? [])
    .flatMap((bundle) => {
      const final = latestFinal(bundle.artifacts)
      if (!final) return []
      const ap = latestApproval(bundle.approvals, final.id)
      const item: ReviewItem = {
        bundle,
        finalId: final.id,
        artifactPath: final.path,
        createdAt: final.created_at,
        decision: ap?.decision === 'approved' || ap?.decision === 'rejected' ? ap.decision : undefined,
        decisionAt: ap?.created_at,
        notes: ap?.notes,
      }
      return [item]
    })
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))

  const pending = items.filter((i) => !i.decision)

  return (
    <div>
      <div className="page-head">
        <div>
          <h1>Review &amp; approval</h1>
          <p className="page-sub muted">
            Human decision before final export — preview the latest render of each project, then approve or request
            changes.
          </p>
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
          <p className="muted">Render a final cut in a project workspace — its latest final appears here for approval.</p>
        </div>
      ) : (
        <>
          <p className="muted small" style={{ marginTop: 0 }}>
            {pending.length} awaiting review · {items.length} final render{items.length === 1 ? '' : 's'} across projects
          </p>
          {items.map((item) => (
            <section key={item.finalId} className="panel review-item">
              <div className="review-item-media">
                <VideoThumb className="review-thumb" src={`/api/artifacts/${item.finalId}/preview`} />
              </div>
              <div className="review-item-body">
                <div className="review-item-head">
                  <Link to={`/projects/${item.bundle.project.id}`} className="inline-link review-item-title">
                    {item.bundle.project.name}
                  </Link>
                  {item.decision ? (
                    <span className={`chip ${item.decision === 'approved' ? 'chip-green' : 'chip-red'}`}>
                      {item.decision === 'approved' ? 'Approved' : 'Changes requested'}
                    </span>
                  ) : (
                    <span className="chip chip-amber">Awaiting review</span>
                  )}
                </div>
                <p className="muted small" style={{ margin: '4px 0 8px' }}>
                  latest final · {fmtDate(item.createdAt)} · {item.artifactPath.replace(/\\/g, '/').split('/').slice(-3).join('/')}
                </p>
                {item.decision && item.decisionAt && (
                  <p className="muted small" style={{ margin: '0 0 8px' }}>
                    decided {fmtDate(item.decisionAt)}
                    {item.notes ? ` — “${item.notes}”` : ''}
                  </p>
                )}
                {!item.decision && (
                  <>
                    <input
                      className="review-notes"
                      placeholder="Review notes (attached to this decision, optional)"
                      aria-label={`Review notes for ${item.bundle.project.name}`}
                      value={notes[item.finalId] ?? ''}
                      onChange={(e) => setNotes((prev) => ({ ...prev, [item.finalId]: e.target.value }))}
                    />
                    <div className="row" style={{ marginTop: 8 }}>
                      <button
                        className="btn-danger-outline"
                        disabled={busy === item.finalId}
                        onClick={() => decide(item, 'rejected')}
                      >
                        Request changes
                      </button>
                      <button
                        className="btn-success"
                        disabled={busy === item.finalId}
                        onClick={() => decide(item, 'approved')}
                      >
                        Approve
                      </button>
                      <Link to={`/projects/${item.bundle.project.id}`} className="muted small">
                        Open workspace →
                      </Link>
                    </div>
                  </>
                )}
              </div>
            </section>
          ))}
          <p className="muted small" style={{ marginTop: 12 }}>
            Publishing remains opt-in. Do not imply a real upload when the connected workflow is a stub or when provider
            authorization is unavailable.
          </p>
        </>
      )}
    </div>
  )
}
