import { useCallback, useEffect, useState } from 'react'
import { api } from '../api'
import type { PublishJob } from '../api'

function publishBadge(status: string): string {
  if (['published', 'dry_run'].includes(status)) return 'succeeded'
  if (status === 'partially_published') return 'running'
  if (status === 'failed') return 'failed'
  if (['submitted', 'submitting', 'scheduled'].includes(status)) return 'running'
  return ''
}

const ALL_PLATFORMS = ['instagram_reels', 'youtube_shorts', 'tiktok', 'youtube']

export default function PublishPanel({ projectId, latestFinalId }: { projectId: string; latestFinalId: string | null }) {
  const [jobs, setJobs] = useState<PublishJob[]>([])
  const [platforms, setPlatforms] = useState<string[]>(['instagram_reels'])
  const [mode, setMode] = useState<'now' | 'schedule' | 'dry_run'>('dry_run')
  const [whenLocal, setWhenLocal] = useState('')
  const [title, setTitle] = useState('')
  const [description, setDescription] = useState('')
  const [hashtags, setHashtags] = useState('')
  const [busy, setBusy] = useState(false)
  const [generating, setGenerating] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const refresh = useCallback(async () => {
    try {
      const b = await api.listPublishJobs(projectId)
      setJobs(b.publish_jobs)
    } catch {
      /* section optional */
    }
  }, [projectId])

  useEffect(() => {
    refresh()
    const t = setInterval(refresh, 10000)
    return () => clearInterval(t)
  }, [refresh])

  function toManilaIso(local: string): string {
    // datetime-local is naive; interpret it as Asia/Manila (+08:00, no DST)
    return `${local}:00+08:00`
  }

  async function generateDraft() {
    setGenerating(true)
    setError('')
    setNotice('')
    try {
      const draft = await api.generateCaption(projectId)
      setTitle(draft.title)
      setDescription(draft.description)
      setHashtags(draft.hashtags.join(' '))
      setNotice('AI draft loaded below - review and edit before publishing.')
    } catch (e: any) {
      setError(e.message)
    } finally {
      setGenerating(false)
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    if (!platforms.length) return
    setBusy(true)
    setError('')
    setNotice('')
    try {
      if (!latestFinalId) {
        setError('No final artifact available to publish.')
        return
      }
      const body: Record<string, unknown> = { platforms, mode, artifact_id: latestFinalId }
      if (mode === 'schedule') {
        if (!whenLocal) {
          setError('Pick a schedule time.')
          return
        }
        body.scheduled_at = toManilaIso(whenLocal)
      }
      if (title.trim()) body.title = title.trim()
      if (description.trim()) body.description = description.trim()
      if (hashtags.trim()) body.hashtags = hashtags.split(/[\s,]+/).filter(Boolean)
      const pub = await api.publish(projectId, body as any)
      setNotice(
        mode === 'dry_run'
          ? 'Dry run OK — n8n was not called. Switch mode to "publish now" when the workflow is live.'
          : mode === 'now'
            ? `Submitted to n8n (${pub.status}).`
            : `Scheduled for ${whenLocal} Asia/Manila.`,
      )
      await refresh()
    } catch (e: any) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  async function retry(id: string) {
    try {
      await api.retryPublish(id)
      await refresh()
    } catch (e: any) {
      setError(e.message)
    }
  }

  async function cancel(id: string) {
    try {
      await api.cancelPublish(id)
      await refresh()
    } catch (e: any) {
      setError(e.message)
    }
  }

  return (
    <section className="card">
      <h2>Publish (via n8n)</h2>
      {!latestFinalId && <p className="muted">Render a final video first.</p>}
      {latestFinalId && (
        <form onSubmit={submit} className="provider-form">
          <div className="row">
            {ALL_PLATFORMS.map((p) => (
              <label key={p} className="check">
                <input
                  type="checkbox"
                  checked={platforms.includes(p)}
                  onChange={(e) =>
                    setPlatforms((prev) =>
                      e.target.checked ? [...prev, p] : prev.filter((x) => x !== p),
                    )
                  }
                />
                {p}
              </label>
            ))}
          </div>
          <div className="row">
            <label>
              mode
              <select value={mode} onChange={(e) => setMode(e.target.value as any)}>
                <option value="dry_run">dry run (no n8n call)</option>
                <option value="now">publish now</option>
                <option value="schedule">schedule</option>
              </select>
            </label>
            {mode === 'schedule' && (
              <label>
                when (Asia/Manila)
                <input type="datetime-local" value={whenLocal} onChange={(e) => setWhenLocal(e.target.value)} />
              </label>
            )}
          </div>
          <label>
            title
            <input value={title} onChange={(e) => setTitle(e.target.value)} />
          </label>
          <div className="row">
            <button
              type="button"
              className="secondary"
              disabled={generating || busy}
              onClick={generateDraft}
            >
              {generating ? 'Thinking…' : 'Generate draft'}
            </button>
            <span className="muted small">AI fills the three fields below - your edits always win.</span>
          </div>
          <label>
            description
            <input value={description} onChange={(e) => setDescription(e.target.value)} />
          </label>
          <label>
            hashtags
            <input value={hashtags} onChange={(e) => setHashtags(e.target.value)} placeholder="#motovlog #night_ride" />
          </label>
          <div className="row">
            <button disabled={busy || !platforms.length}>
              {busy ? 'Working…' : mode === 'dry_run' ? 'Dry run' : mode === 'now' ? 'Publish now' : 'Schedule'}
            </button>
            <span className="muted small">Publishing requires an approved review of the latest final.</span>
          </div>
        </form>
      )}
      <p className="muted small">Local export is separate from publishing. n8n acceptance is <b>submitted</b>; only platform callbacks produce <b>published</b>, <b>partially_published</b> or <b>failed</b>.</p>
      {error && <p className="error" role="alert">{error}</p>}
      {notice && <p className="notice" role="status" aria-live="polite">{notice}</p>}

      {jobs.length > 0 && (
        <table>
          <thead>
            <tr>
              <th>Created</th>
              <th>Mode</th>
              <th>Platforms</th>
              <th>Status</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {jobs.map((j) => (
              <tr key={j.id}>
                <td className="small">{new Date(j.created_at).toLocaleString()}</td>
                <td>{j.mode}</td>
                <td className="small">
                  {j.results.map((r) => (
                    <div key={r.platform}>
                      {r.platform}: <b>{r.state}</b>
                      {r.external_id ? ` (${r.external_id})` : ''}
                    </div>
                  ))}
                </td>
                <td>
                  <span className={`badge badge-${publishBadge(j.status)}`}>{j.status}</span>
                  {j.last_error && <div className="stage-error">{j.last_error.slice(0, 300)}</div>}
                </td>
                <td>
                  {j.status === 'failed' && (
                    <button className="secondary" onClick={() => retry(j.id)}>
                      Retry
                    </button>
                  )}
                  {j.status === 'scheduled' && (
                    <button className="secondary" onClick={() => cancel(j.id)}>
                      Cancel
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  )
}
