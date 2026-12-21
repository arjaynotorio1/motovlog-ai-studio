import { useEffect, useState } from 'react'
import { api } from '../api'
import type { Provider, ProviderTestResult } from '../api'

interface Draft {
  base_url: string
  model: string
  enabled: boolean
  api_key: string
}

interface HealthLite {
  timezone: string
  n8n_webhook_configured: boolean
}

export default function SettingsPage() {
  const [providers, setProviders] = useState<Provider[]>([])
  const [secretBackend, setSecretBackend] = useState('')
  const [health, setHealth] = useState<HealthLite | null>(null)
  const [drafts, setDrafts] = useState<Record<string, Draft>>({})
  const [results, setResults] = useState<Record<string, ProviderTestResult | { error: string }>>({})
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  async function refresh() {
    try {
      const body = await api.listProviders()
      setProviders(body.providers)
      setSecretBackend(body.secret_backend)
      setDrafts((prev) => {
        const next: Record<string, Draft> = { ...prev }
        for (const p of body.providers) {
          if (!next[p.id]) next[p.id] = { base_url: p.base_url, model: p.model, enabled: p.enabled, api_key: '' }
        }
        return next
      })
    } catch (e: any) {
      setError(e.message)
    }
  }

  useEffect(() => {
    refresh()
    api
      .health()
      .then((h: any) => setHealth({ timezone: h.timezone, n8n_webhook_configured: h.n8n_webhook_configured }))
      .catch(() => {})
  }, [])

  function setDraft(id: string, patch: Partial<Draft>) {
    setDrafts((prev) => ({ ...prev, [id]: { ...prev[id], ...patch } }))
  }

  async function save(p: Provider) {
    const d = drafts[p.id]
    if (!d) return
    setBusy(p.id)
    setError('')
    setNotice('')
    try {
      const body: Record<string, unknown> = {
        base_url: d.base_url,
        model: d.model,
        enabled: d.enabled,
      }
      if (d.api_key.trim()) body.api_key = d.api_key.trim()
      await api.saveProvider(p.id, body)
      setDraft(p.id, { api_key: '' })
      setNotice(`${p.display} saved${d.api_key.trim() ? ' (key stored in Windows Credential Manager)' : ''}`)
      await refresh()
    } catch (e: any) {
      setError(e.message)
    } finally {
      setBusy('')
    }
  }

  async function removeKey(p: Provider) {
    setBusy(p.id)
    setError('')
    try {
      await api.deleteProviderKey(p.id)
      setNotice(`${p.display}: stored key removed`)
      await refresh()
    } catch (e: any) {
      setError(e.message)
    } finally {
      setBusy('')
    }
  }

  async function test(p: Provider, withDraftKey: boolean) {
    const d = drafts[p.id]
    setBusy(p.id)
    setError('')
    try {
      const body: Record<string, unknown> = {}
      if (withDraftKey && d.api_key.trim()) body.api_key = d.api_key.trim()
      const result = await api.testProvider(p.id, body)
      setResults((prev) => ({ ...prev, [p.id]: result }))
      if (withDraftKey && d.api_key.trim()) setDraft(p.id, { api_key: '' })
    } catch (e: any) {
      setResults((prev) => ({ ...prev, [p.id]: { error: e.message } }))
    } finally {
      setBusy('')
    }
  }

  const activeProvider = providers.find((p) => p.enabled && p.api_key_set) ?? null

  return (
    <div>
      <div className="page-head">
        <div>
          <h1>Settings</h1>
          <p className="page-sub muted">Application preferences and AI provider configuration supported by this build.</p>
        </div>
      </div>

      {error && <p className="error">{error}</p>}
      {notice && <p className="notice">{notice}</p>}

      <div className="ws-two settings-top">
        <section className="panel">
          <div className="panel-head">
            <span className="panel-title">Application</span>
          </div>
          <div className="kv-list">
            <div className="kv-row">
              <span className="kv-key">Product</span>
              <span className="kv-val">AI-VID Production Suite</span>
            </div>
            <div className="kv-row">
              <span className="kv-key">Appearance</span>
              <span className="kv-val">Dark cinematic (fixed)</span>
            </div>
            <div className="kv-row">
              <span className="kv-key">Approval mode</span>
              <span className="kv-val">Review before final export</span>
            </div>
            <div className="kv-row">
              <span className="kv-key">Original media</span>
              <span className="kv-val">Read-only (INPUT/ and REFERENCES/ guarded)</span>
            </div>
            <div className="kv-row">
              <span className="kv-key">Timezone</span>
              <span className="kv-val">{health?.timezone ?? '—'}</span>
            </div>
            <div className="kv-row">
              <span className="kv-key">Publishing (n8n)</span>
              <span className="kv-val">
                {health?.n8n_webhook_configured ? 'enabled for this session' : 'opt-in — currently off'}
              </span>
            </div>
          </div>
        </section>

        <section className="panel">
          <div className="panel-head">
            <span className="panel-title">Secret storage</span>
          </div>
          <div className="kv-list">
            <div className="kv-row">
              <span className="kv-key">Backend</span>
              <span className="kv-val mono small">{secretBackend || '…'}</span>
            </div>
            <div className="kv-row">
              <span className="kv-key">Director chat uses</span>
              <span className="kv-val">
                {activeProvider ? `${activeProvider.display} · ${activeProvider.model}` : 'no enabled provider with a key'}
              </span>
            </div>
          </div>
          <p className="muted small" style={{ marginTop: 10 }}>
            Keys live only in the OS credential store. They are never sent to the browser, never logged, and never
            written to disk by this app.
          </p>
        </section>
      </div>

      <div className="section-head">
        <h2>AI providers</h2>
        <p className="page-sub muted">Connection state comes from real provider checks — press Test to verify reachability.</p>
      </div>

      {providers.map((p) => {
        const d = drafts[p.id]
        const r = results[p.id]
        const reachable = r && 'ok' in r ? (r.ok ? 'reachable' : 'unreachable') : 'untested'
        return (
          <section key={p.id} className="panel provider-card">
            <div className="provider-head">
              <div className="provider-head-main">
                <span className="provider-name">{p.display}</span>
                <span className="muted mono small">{p.protocol}</span>
              </div>
              <div className="provider-chips">
                <span className={`chip ${p.enabled ? 'chip-green' : ''}`}>{p.enabled ? 'Enabled' : 'Disabled'}</span>
                <span className={`chip ${p.api_key_set ? 'chip-green' : ''}`}>
                  {p.api_key_set ? 'Key stored' : 'No key'}
                </span>
                <span className={`chip ${p === activeProvider ? 'chip-purple' : ''}`}>
                  {p === activeProvider ? 'Active' : 'Inactive'}
                </span>
                <span
                  className={`chip ${
                    reachable === 'reachable' ? 'chip-green' : reachable === 'unreachable' ? 'chip-red' : ''
                  }`}
                  title="Result of the last Test in this page session"
                >
                  {reachable === 'reachable' ? 'Reachable' : reachable === 'unreachable' ? 'Unreachable' : 'Untested'}
                </span>
              </div>
            </div>

            {d && (
              <div className="provider-form">
                <label>
                  base URL
                  <input value={d.base_url} onChange={(e) => setDraft(p.id, { base_url: e.target.value })} />
                </label>
                <label>
                  model
                  <input value={d.model} onChange={(e) => setDraft(p.id, { model: e.target.value })} />
                </label>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={d.enabled}
                    onChange={(e) => setDraft(p.id, { enabled: e.target.checked })}
                  />
                  enabled
                </label>
                <label>
                  API key {p.api_key_set && <span className="muted">(a key is stored — type to replace)</span>}
                  <input
                    type="password"
                    placeholder={p.api_key_set ? '••••••••••••' : 'paste key…'}
                    value={d.api_key}
                    onChange={(e) => setDraft(p.id, { api_key: e.target.value })}
                  />
                </label>
                <div className="row">
                  <button className="btn-primary" disabled={busy === p.id} onClick={() => save(p)}>
                    Save
                  </button>
                  <button className="secondary" disabled={busy === p.id} onClick={() => test(p, true)}>
                    Test with typed key
                  </button>
                  {p.api_key_set && (
                    <>
                      <button className="secondary" disabled={busy === p.id} onClick={() => test(p, false)}>
                        Test stored key
                      </button>
                      <button className="secondary" disabled={busy === p.id} onClick={() => removeKey(p)}>
                        Remove key
                      </button>
                    </>
                  )}
                  <a className="muted" href={p.key_url} target="_blank" rel="noreferrer">
                    get a key ↗
                  </a>
                </div>
              </div>
            )}

            <ul className="muted small notes">
              {p.notes.map((n, i) => (
                <li key={i}>{n}</li>
              ))}
            </ul>

            {r && !('ok' in r) ? (
              <p className="error">{r.error}</p>
            ) : r ? (
              r.ok ? (
                <p className="notice">
                  Reachable: {r.protocol} · {r.latency_ms} ms · model {r.model}
                  {r.reply_preview ? ` · replied “${r.reply_preview}”` : ''}
                </p>
              ) : (
                <p className="error">
                  Failed ({r.error?.code}){r.http_status ? ` HTTP ${r.http_status}` : ''}: {r.error?.message}
                </p>
              )
            ) : null}
          </section>
        )
      })}

      <p className="muted small" style={{ marginTop: 12 }}>
        Note: a GLM <b>Coding Plan</b> key (the kind used by OpenCode / Claude Code) is only accepted on Z.ai&apos;s
        coding endpoint. Use a Standard API key for the general endpoint, or point the base URL at the coding endpoint
        explicitly.
      </p>
    </div>
  )
}
