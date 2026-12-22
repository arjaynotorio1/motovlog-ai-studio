import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import { api } from '../api'
import type { Provider, ProviderTestResult } from '../api'
import HealthPage from './HealthPage'

type SettingsTab = 'general' | 'providers' | 'health' | 'advanced'

const TABS: { id: SettingsTab; label: string }[] = [
  { id: 'general', label: 'General' },
  { id: 'providers', label: 'AI Providers' },
  { id: 'health', label: 'System Health' },
  { id: 'advanced', label: 'Advanced' },
]

const ASPECT_KEY = 'studio.editor.aspect'

const ADVANCED_LINKS: { to: string; label: string; desc: string; planned?: boolean }[] = [
  { to: '/renders', label: 'Production jobs', desc: 'Queued, running and completed render / QC jobs across projects.' },
  { to: '/agent-activity', label: 'Agent Activity', desc: 'Recent task runs from real job records.' },
  { to: '/agent-logs', label: 'Agent Logs', desc: 'Per-job execution logs (raw diagnostics).' },
  { to: '/publishing', label: 'Publishing', desc: 'Publish requests and per-platform state through n8n (stub workflow).' },
  { to: '/timelines', label: 'Timelines', desc: 'Timeline editing — not implemented.', planned: true },
  { to: '/assets', label: 'Assets / Templates', desc: 'Reusable assets and templates — not implemented.', planned: true },
]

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
  const [tab, setTab] = useState<SettingsTab>('general')
  const [providers, setProviders] = useState<Provider[]>([])
  const [secretBackend, setSecretBackend] = useState('')
  const [health, setHealth] = useState<HealthLite | null>(null)
  const [drafts, setDrafts] = useState<Record<string, Draft>>({})
  const [results, setResults] = useState<Record<string, ProviderTestResult | { error: string }>>({})
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [defaultAspect, setDefaultAspect] = useState<'16:9' | '9:16'>(() => {
    try {
      const saved = window.localStorage.getItem(ASPECT_KEY)
      return saved === '16:9' || saved === '9:16' ? saved : '9:16'
    } catch {
      return '9:16'
    }
  })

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

  function setAspect(v: '16:9' | '9:16') {
    setDefaultAspect(v)
    try {
      window.localStorage.setItem(ASPECT_KEY, v)
    } catch {
      /* storage unavailable */
    }
  }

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
    {
      label: 'Security',
      items: [
        { label: 'Secret storage', value: secretBackend || '…' },
        { label: 'Timezone', value: health?.timezone ?? '—' },
      ],
    },
  ]

  return (
    <div>
      <div className="page-head">
        <div>
          <h1>Settings</h1>
          <p className="page-sub muted">Application preferences, AI providers, and system health.</p>
        </div>
      </div>

      {error && <p className="error">{error}</p>}
      {notice && <p className="notice">{notice}</p>}

      <div className="settings-tabs" role="tablist" aria-label="Settings sections">
        {TABS.map((t) => (
          <button
            key={t.id}
            type="button"
            role="tab"
            aria-selected={tab === t.id}
            className={`settings-tab ${tab === t.id ? 'active' : ''}`}
            onClick={() => setTab(t.id)}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'general' && (
        <div className="ws-two settings-top">
          <section className="panel">
            <div className="panel-head">
              <span className="panel-title">General settings</span>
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
          </section>

          <div className="ws-col">
            <section className="panel">
              <div className="panel-head">
                <span className="panel-title">Editor defaults</span>
              </div>
              <label className="editor-field">
                Default preview aspect
                <select value={defaultAspect} onChange={(e) => setAspect(e.target.value as '16:9' | '9:16')}>
                  <option value="9:16">9:16 (Vertical)</option>
                  <option value="16:9">16:9 (Landscape)</option>
                </select>
              </label>
              <p className="muted small" style={{ marginTop: 8 }}>
                Used as the starting preview frame when a project editor opens. The frame toggle stays display-only —
                the rendered file keeps its own aspect.
              </p>
            </section>
            <section className="panel">
              <div className="panel-head">
                <span className="panel-title">Review before export</span>
              </div>
              <p className="muted small" style={{ margin: 0 }}>
                Always on. Rendering previews runs autonomously, but an artifact must be explicitly approved before it
                can be published — enforced by the approval API.
              </p>
            </section>
          </div>
        </div>
      )}

      {tab === 'providers' && (
        <>
          <div className="ws-two settings-top">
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
                    <a key={p.id} href={`#prov-${p.id}`} className="prov-row" title="Jump to configuration">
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
                <span className="panel-title">Secret storage</span>
              </div>
              <p className="muted small" style={{ marginTop: 0 }}>
                Keys live only in the OS credential store (<span className="mono">{secretBackend || '…'}</span>). They
                are never sent to the browser, never logged, and never written to disk by this app.
              </p>
              <p className="muted small" style={{ marginBottom: 0 }}>
                The Director chat in each project editor uses the first active provider, or the one you pick in the
                chat panel&apos;s Provider selector.
              </p>
            </section>
          </div>

          <div className="section-head">
            <h2>Provider configuration</h2>
            <p className="page-sub muted">Edit endpoints, models, and keys per provider.</p>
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
            coding endpoint. Use a Standard API key for the general endpoint, or point the base URL at the coding
            endpoint explicitly.
          </p>
        </>
      )}

      {tab === 'health' && <HealthPage embedded />}

      {tab === 'advanced' && (
        <>
          <div className="section-head" style={{ marginTop: 0 }}>
            <h2>Advanced</h2>
            <p className="page-sub muted">
              Technical pages consolidated from the old navigation — nothing was removed, these remain fully available.
            </p>
          </div>
          <div className="adv-grid">
            {ADVANCED_LINKS.map((l) => (
              <Link key={l.to} to={l.to} className="adv-link panel">
                <div className="adv-link-head">
                  <span className="adv-link-name">{l.label}</span>
                  {l.planned && <span className="chip">Planned</span>}
                </div>
                <span className="muted small">{l.desc}</span>
              </Link>
            ))}
          </div>
        </>
      )}
    </div>
  )
}
