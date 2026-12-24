import { afterEach, describe, expect, it, vi } from 'vitest'
import { api, ApiError } from '../src/api'

afterEach(() => { vi.restoreAllMocks() })

describe('jobLog error handling', () => {
  it('returns successful log text and size header', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('line one\nline two', {
      status: 200, headers: { 'X-Log-Size': '18' },
    }))
    const res = await api.jobLog('job1', 0)
    expect(res.text).toBe('line one\nline two')
    expect(res.size).toBe(18)
  })

  it('distinguishes an empty log from an error', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('', { status: 200, headers: { 'X-Log-Size': '0' } }))
    const res = await api.jobLog('job1', 0)
    expect(res.text).toBe('')
    expect(res.size).toBe(0)
  })

  it.each([
    [404, 'not_found', 'Job log missing'],
    [403, 'forbidden', 'Log access denied'],
    [500, 'server_error', 'Backend failed'],
  ])('surfaces HTTP %s as ApiError instead of log text', async (status, code, message) => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ error: { code, message } }), {
      status, headers: { 'Content-Type': 'application/json' },
    }))
    await expect(api.jobLog('job1', 0)).rejects.toMatchObject({ status, code, message, kind: 'http' })
  })

  it('handles malformed error responses safely', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('<html>oops</html>', { status: 500 }))
    await expect(api.jobLog('job1', 0)).rejects.toMatchObject({ status: 500, code: 'server_error', kind: 'http' })
  })

  it('normalizes network and aborted errors', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'))
    await expect(api.jobLog('job1', 0)).rejects.toMatchObject({ code: 'network_error', kind: 'network' })
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(Object.assign(new Error('aborted'), { name: 'AbortError' }))
    await expect(api.jobLog('job1', 0)).rejects.toMatchObject({ code: 'aborted', kind: 'aborted' })
  })

  it('request helper parses standard error envelopes', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({
      error: { code: 'job_active', message: 'project already has an active job' },
    }), { status: 409, headers: { 'Content-Type': 'application/json' } }))
    const err = await api.getJob('j1').catch((e) => e)
    expect(err).toBeInstanceOf(ApiError)
    expect(err).toMatchObject({ status: 409, code: 'job_active', message: 'project already has an active job' })
  })
})
