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

  const settingGroups: { label: string; items: { label: string; value: string }[] }[] = [
    {
      label: 'Appearance',
      items: [
        { label: 'Theme', value: 'Dark cinematic' },
        { label: 'Accent', value: 'Purple' },
      ],
    },
    {
      label: 'Workspace',
      items: [
        { label: 'Studio name', value: 'AI-VID Production Suite' },
        { label: 'Default export', value: '9:16 vertical (current pipeline)' },
      ],
    },
    {
      label: 'Local AI',
      items: [
        { label: 'Provider', value: activeProvider ? activeProvider.display : 'Not configured' },
        { label: 'Model', value: activeProvider ? activeProvider.model : '—' },
      ],
    },
    {
      label: 'Production',
      items: [
        { label: 'Approval mode', value: 'Review before final export' },
        { label: 'Original media', value: 'Read-only to agents' },
      ],
    },
  ]

  return (
    <div>
      <div className="page-head">
        <div>
          <h1>Settings &amp; system health</h1>
          <p className="page-sub muted">
            Preferences supported by the current app. Configured, available, and active provider states are distinguished.
          </p>
        </div>
      </div>

      {error && <p className="error">{error}</p>}
      {notice && <p className="notice">{notice}</p>}

      <div className="ws-two settings-top">
        <section className="panel">
          <div className="panel-head">
            <span className="panel-title">Application settings</span>
          </div>
          <p className="muted small" style={{ marginTop: 0 }}>
            Preferences supported by the current app
          </p>
          {settingGroups.map((g) => (
            <div key={g.label} className="set-group">
              <div className="set-group-label">{g.label}</div>
              <div className="set-grid">
                {g.items.map((it) => (
                  <div key={it.label} className="set-item">
                    <span className="set-item-label">{it.label}</span>
                    <span className="set-item-value">{it.value}</span>
                  </div>
                ))}
              </div>
            </div>
          ))}
          <div className="set-group">
            <div className="set-group-label">Security</div>
            <div className="set-grid">
              <div className="set-item">
                <span className="set-item-label">Secret storage</span>
                <span className="set-item-value mono small">{secretBackend || '…'}</span>
              </div>
              <div className="set-item">
                <span className="set-item-label">Timezone</span>
                <span className="set-item-value">{health?.timezone ?? '—'}</span>
              </div>
            </div>
          </div>
        </section>

        <div className="ws-col">
          <section className="panel">
            <div className="panel-head">
              <span className="panel-title">AI providers</span>
            </div>
            <p className="muted small" style={{ marginTop: 0 }}>
              Connection state comes from real provider health checks
            </p>
            <div className="prov-list">
              {providers.map((p) => {
                const on = p.enabled && p.api_key_set
                const state = on ? 'Active' : p.api_key_set ? 'Key stored · disabled' : 'Not configured'
                return (
                  <a
                    key={p.id}
                    href={`#prov-${p.id}`}
                    className="prov-row"
                    title="Jump to configuration"
                  >
                    <span className={`dot ${on ? 'dot-ok' : ''}`} />
                    <span className="prov-row-main">
                      <span className="prov-row-name">{p.display}</span>
                      <span className="prov-row-sub muted small">
                        {p.protocol === 'anthropic' ? 'Anthropic Messages protocol' : 'OpenAI-compatible'}
                      </span>
                    </span>
                    <span className={`prov-row-state ${on ? 'st-ok' : 'st-muted'}`}>{state}</span>
                  </a>
                )
              })}
              <div className="prov-row">
                <span className={`dot ${health?.n8n_webhook_configured ? 'dot-ok' : ''}`} />
                <span className="prov-row-main">
                  <span className="prov-row-name">n8n publishing</span>
                  <span className="prov-row-sub muted small">Opt-in workflow integration</span>
                </span>
                <span className={`prov-row-state ${health?.n8n_webhook_configured ? 'st-warn' : 'st-muted'}`}>
                  {health?.n8n_webhook_configured ? 'Stub workflow enabled' : 'Not configured'}
                </span>
              </div>
            </div>
          </section>

          <section className="panel">
            <div className="panel-head">
              <span className="panel-title">System monitor</span>
            </div>
            <p className="muted small" style={{ marginTop: 0 }}>
              Read actual local resource and service telemetry
            </p>
            <div className="health-list">
              {['GPU utilization', 'RAM usage', 'VRAM usage', 'CPU utilization'].map((label) => (
                <div key={label} className="health-row">
                  <span>{label}</span>
                  <span className="chip" title="No telemetry endpoint exists in this build">
                    Unavailable
                  </span>
                </div>
              ))}
            </div>
            <p className="muted small" style={{ marginTop: 8 }}>
              No resource telemetry endpoint exists in this build — values are not estimated or hard-coded.
            </p>
          </section>
        </div>
      </div>

      <div className="section-head">
        <h2>Provider configuration</h2>
        <p className="page-sub muted">
          Edit endpoints, models, and keys. Keys live only in the OS credential store — never sent to the browser,
          never logged, never written to disk by this app.
        </p>
      </div>

      {providers.map((p) => {
        const d = drafts[p.id]
        const r = results[p.id]
        const reachable = r && 'ok' in r ? (r.ok ? 'reachable' : 'unreachable') : 'untested'
        return (
          <section key={p.id} id={`prov-${p.id}`} className="panel provider-card">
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
