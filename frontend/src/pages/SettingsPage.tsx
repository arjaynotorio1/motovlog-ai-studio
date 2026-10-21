import { useEffect, useState } from 'react'
import { api } from '../api'
import type { Provider, ProviderTestResult } from '../api'

interface Draft {
  base_url: string
  model: string
  enabled: boolean
  api_key: string
}

export default function SettingsPage() {
  const [providers, setProviders] = useState<Provider[]>([])
  const [secretBackend, setSecretBackend] = useState('')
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

  return (
    <div>
      <h1>AI provider settings</h1>
      <p className="muted">
        Keys are stored only in the OS credential store (<span className="mono">{secretBackend || '…'}</span>). They are never sent to the browser, never logged, and never written to disk by this app.
      </p>
      <p className="muted">
        Note: a GLM <b>Coding Plan</b> key (the kind used by OpenCode / Claude Code) is not valid here — Z.ai
        limits those keys to supported coding tools. Use a <b>Standard API key</b> (pay-as-you-go) from each
        provider's console.
      </p>

      {error && <p className="error">{error}</p>}
      {notice && <p className="notice">{notice}</p>}

      {providers.map((p) => {
        const d = drafts[p.id]
        const r = results[p.id]
        return (
          <section key={p.id} className="card">
            <h2>
              {p.display}{' '}
              <span className={`badge ${p.api_key_set ? 'badge-succeeded' : ''}`}>
                key {p.api_key_set ? 'stored' : 'not set'}
              </span>{' '}
              <span className={`badge ${p.enabled ? 'badge-ready' : ''}`}>{p.enabled ? 'enabled' : 'disabled'}</span>
              <span className="muted mono"> {p.protocol}</span>
            </h2>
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
                  <button disabled={busy === p.id} onClick={() => save(p)}>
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
                  Connected: {r.protocol} · {r.latency_ms} ms · model {r.model}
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
    </div>
  )
}
