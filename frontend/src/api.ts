export type ApiErrorKind = 'http' | 'network' | 'timeout' | 'aborted' | 'parse'

export class ApiError extends Error {
  code: string
  status: number
  kind: ApiErrorKind
  constructor(status: number, code: string, message: string, kind: ApiErrorKind = 'http') {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.kind = kind
  }
}

export function normalizeApiError(e: unknown): ApiError {
  if (e instanceof ApiError) return e
  const err = e as { name?: string; message?: string } | null
  if (err?.name === 'AbortError') return new ApiError(0, 'aborted', 'Request was cancelled.', 'aborted')
  if (err?.name === 'TimeoutError') return new ApiError(0, 'timeout', 'The local server took too long to respond. Check that the studio is running.', 'timeout')
  return new ApiError(0, 'network_error', err?.message || 'Could not reach the local studio. Check that it is running.', 'network')
}

function parseErrorBody(text: string, status: number): { code: string; message: string } {
  try {
    const body = JSON.parse(text)
    const err = body?.error
    if (err && typeof err === 'object' && typeof err.message === 'string') {
      return { code: typeof err.code === 'string' ? err.code : 'unknown', message: err.message }
    }
    if (typeof body?.detail === 'string') return { code: `http_${status}`, message: body.detail }
  } catch {
    /* fall through */
  }
  if (status === 404) return { code: 'not_found', message: 'The requested item was not found.' }
  if (status === 403) return { code: 'forbidden', message: 'This action is not allowed.' }
  if (status >= 500) return { code: 'server_error', message: 'The local studio encountered an error. Check the backend log.' }
  return { code: 'unknown', message: `Request failed (HTTP ${status}).` }
}

async function fetchOrThrow(path: string, init?: RequestInit): Promise<Response> {
  try {
    return await fetch(path, init)
  } catch (e) {
    throw normalizeApiError(e)
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const isForm = init?.body instanceof FormData
  const res = await fetchOrThrow(path, {
    headers: init?.body && !isForm ? { 'Content-Type': 'application/json' } : undefined,
    ...init,
  })
  if (res.status === 204) return undefined as T
  const text = await res.text()
  let body: unknown = null
  if (text) {
    try {
      body = JSON.parse(text)
    } catch {
      body = null
    }
  }
  if (!res.ok) {
    const err = parseErrorBody(text, res.status)
    throw new ApiError(res.status, err.code, err.message, 'http')
  }
  if (text && body === null) {
    throw new ApiError(res.status, 'invalid_response', 'The server returned an unexpected response.', 'parse')
  }
  return body as T
}

export interface Project {
  id: string
  name: string
  slug: string
  status: string
  platform: string
  duration_s: number
  root_path: string
  archived_at?: string | null
  settings?: Record<string, unknown>
  active_aspect?: string
  created_at: string
  updated_at: string
  suite?: {
    stage?: string | null
    current_version?: string | null
    source_media_count?: number
    qc_status?: string | null
    error?: string
  }
}

export interface AppSettings {
  general?: {
    theme?: string
    accent?: string
    autosave?: boolean
    startup_behavior?: string
    default_projects_root?: string
    confirm_destructive?: boolean
  }
  editor?: {
    default_aspect?: string
    default_fps?: number
    preview_quality?: string
    snapping?: boolean
    timeline_zoom?: number
    track_height?: string
    title_size_px?: number
    title_color?: string
  }
  storage?: { proxy_policy?: string; cache_dir?: string }
  performance?: {
    encoder?: string
    proxy_height?: number
    max_parallel_jobs?: number
    max_proxy_jobs?: number
  }
  camera?: { insv_policy?: string; audio_stream?: string; relink_mode?: string }
  advanced?: { debug_mode?: boolean; feature_flags?: Record<string, boolean> }
  [section: string]: unknown
}

export interface ProxyStatus {
  needs_proxy: boolean
  state: 'not_needed' | 'missing' | 'queued' | 'running' | 'ready' | 'failed' | 'cancelled'
  progress: number
  error?: string | null
}

export interface MediaAsset {
  id: string
  filename: string
  managed_path: string
  original_path?: string | null
  storage_mode?: 'linked' | 'copy'
  linked?: boolean
  missing?: boolean
  kind: string
  size_bytes: number
  fingerprint?: string | null
  probe: Record<string, unknown> | null
  has_audio: boolean | null
  warnings: string[]
  created_at: string
}

export interface StageRun {
  name: string
  status: string
  attempt: number
  started_at: string | null
  finished_at: string | null
  error_details: string | null
}

export interface Job {
  id: string
  project_id: string
  job_type: string
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled'
  requested_options: Record<string, unknown>
  created_at: string
  started_at: string | null
  finished_at: string | null
  cancel_requested: boolean
  error: string | null
  revision_id?: number | null
  progress?: number
  outputs?: Record<string, unknown> | null
  stages: StageRun[]
}

export interface Artifact {
  id: string
  project_id: string
  job_id: string | null
  type: string
  path: string
  validation: string
  revision_id?: number | null
  size_bytes: number | null
  created_at: string
}

export interface Approval {
  id: string
  project_id: string
  artifact_id: string
  decision: 'approved' | 'rejected'
  notes: string | null
  artifact_path: string
  artifact_size: number | null
  current_size: number | null
  file_status: 'intact' | 'changed' | 'missing' | 'unknown'
  revision_id?: number | null
  actor?: string
  created_at: string
}

export interface Provider {
  id: string
  display: string
  protocol: string
  default_base_url: string
  default_model: string
  key_url: string
  notes: string[]
  base_url: string
  model: string
  enabled: boolean
  configured: boolean
  api_key_set: boolean
  timeout_s?: number
  max_retries?: number
  supports_vision?: boolean
  updated_at: string | null
}

export interface ProviderTestResult {
  ok: boolean
  protocol: string
  base_url: string
  model: string
  http_status: number | null
  latency_ms: number | null
  reply_preview: string | null
  error: { code: string; message: string } | null
}

export interface ChatExecutionAction {
  action_index: number
  action_type: string
  status: 'pending' | 'running' | 'succeeded' | 'failed' | 'skipped' | 'rolled_back' | string
  error?: string | null
  result?: Record<string, unknown> | null
  started_at?: string | null
  finished_at?: string | null
}

export interface ChatExecution {
  id: string
  attempt: number
  status: string
  rollback_status?: string | null
  error?: string | null
  started_at?: string | null
  finished_at?: string | null
  actions: ChatExecutionAction[]
}

export interface ChatAction {
  type: string
  applied?: boolean
  failed?: boolean
  rolled_back?: boolean
  rollback_status?: string | null
  rollback_detail?: string | null
  execution_status?: string | null
  error?: string | null
  executed?: boolean
  revision?: number
  aspect?: string
  operations?: string[]
  options?: Record<string, unknown>
  target?: string
  summary?: string
  result?: Record<string, unknown>
  [key: string]: unknown
}

export interface ToolTrailEntry {
  type: string
  ok?: boolean
  summary?: string
}

export interface ChatMessage {
  id: string
  role: 'user' | 'assistant'
  content: string
  actions: ChatAction[]
  question: string | null
  status: 'proposed' | 'executing' | 'partial' | 'failed' | 'executed' | 'dismissed' | 'none' | string
  warnings: string[]
  tool_trail?: ToolTrailEntry[]
  execution?: ChatExecution | null
  created_at: string
}

export interface ChatExecuteResult {
  message_id: string
  status: string
  jobs: { job_id: string; job_type: string }[]
  results: { type: string; ok: boolean; summary?: string; error?: string; result?: Record<string, unknown>; action_index?: number }[]
  project_deleted?: boolean
  execution?: ChatExecution
  failure_index?: number
  rollback_status?: string | null
}

export interface MusicFile {
  file: string
  size_bytes: number
  linked?: boolean
  duration_s?: number
  source_path?: string
  missing?: boolean
}

export interface WaveformData {
  peaks: number[]
  sample_rate: number
  duration_s: number
}

export interface AssetAnalysis {
  asset_id: string
  filename: string
  status?: 'ready' | 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'pending' | string
  analysis_pending?: boolean
  job_id?: string | null
  reason?: string
  duration_s?: number
  keyframes: { t: number; url: string }[]
  has_contact_sheet: boolean
  contact_sheet_url?: string
  scenes: number[]
  vision: {
    used: boolean
    provider?: string
    model?: string
    summary?: string
    scenes?: { start_s: number; end_s: number; description: string }[]
    reason?: string
  }
  generated_at?: string | null
}

export interface PublishResult {
  platform: string
  state: string
  external_id: string | null
  detail: string | null
  updated_at: string
}

export type PublishStatus =
  | 'scheduled' | 'submitting' | 'submitted' | 'published'
  | 'partially_published' | 'failed' | 'cancelled' | 'dry_run' | string

export interface PublishJob {
  id: string
  project_id: string
  artifact_id: string
  mode: string
  platforms: string[]
  status: string
  scheduled_at: string | null
  submitted_at: string | null
  attempts: number
  last_error: string | null
  idempotency_key: string
  created_at: string
  results: PublishResult[]
}

export const api = {
  health: () => request<Record<string, unknown>>('/api/health'),
  listProjects: () => request<{ projects: Project[] }>('/api/projects'),
  createProject: (body: {
    name: string; platform?: string; duration_s?: number; aspect?: string; fps?: number;
    data_root?: string | null; starter_media_path?: string | null;
  }) =>
    request<Project>('/api/projects', { method: 'POST', body: JSON.stringify(body) }),
  getProject: (id: string) => request<Project>(`/api/projects/${id}`),
  updateProject: (id: string, body: { name?: string; platform?: string; duration_s?: number; active_aspect?: string; settings?: Record<string, unknown> }) =>
    request<Project>(`/api/projects/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  archiveProject: (id: string) => request<Project>(`/api/projects/${id}/archive`, { method: 'POST' }),
  restoreProject: (id: string) => request<Project>(`/api/projects/${id}/restore`, { method: 'POST' }),
  duplicateProject: (id: string) => request<Project>(`/api/projects/${id}/duplicate`, { method: 'POST' }),
  deleteProject: (id: string, deleteFiles: boolean) =>
    request<{ deleted_id: string; files_deleted: boolean }>(
      `/api/projects/${id}?delete_files=${deleteFiles ? 'true' : 'false'}`,
      { method: 'DELETE' },
    ),
  importMedia: (projectId: string, sourcePath: string) =>
    request<MediaAsset>(`/api/projects/${projectId}/media`, {
      method: 'POST',
      body: JSON.stringify({ source_path: sourcePath }),
    }),
  relinkMedia: (projectId: string, assetId: string, sourcePath: string) =>
    request<MediaAsset>(`/api/projects/${projectId}/media/${assetId}/relink`, {
      method: 'POST',
      body: JSON.stringify({ source_path: sourcePath }),
    }),
  validateRelink: (projectId: string, assetId: string, sourcePath: string) =>
    request<{
      ok: boolean; matches: boolean; mismatches: string[]; warnings: string[];
      registered_path: string; new_path: string;
      old: { duration?: number; width?: number; height?: number; size_bytes?: number; vcodec?: string };
      new: { duration?: number; width?: number; height?: number; size_bytes?: number; vcodec?: string };
    }>(`/api/projects/${projectId}/media/${assetId}/relink/validate`, {
      method: 'POST', body: JSON.stringify({ source_path: sourcePath }),
    }),
  revealMedia: (projectId: string, assetId: string) =>
    request<{ revealed: boolean; path: string }>(`/api/projects/${projectId}/media/${assetId}/reveal`, { method: 'POST' }),
  listMedia: (projectId: string) =>
    request<{ assets: MediaAsset[]; total?: number }>(`/api/projects/${projectId}/media`),
  mediaLibrary: (params: {
    project_id?: string; q?: string; codec?: string; source?: string; resolution?: string;
    missing_only?: boolean; min_duration?: number; max_duration?: number; limit?: number; offset?: number;
  }) => {
    const sp = new URLSearchParams()
    for (const [k, v] of Object.entries(params)) {
      if (v === undefined || v === null || v === '' || v === false) continue
      sp.set(k, String(v))
    }
    return request<{
      items: { asset: MediaAsset; project: { id: string; name: string; platform: string } }[]
      total: number
      limit: number
      offset: number
      next_offset: number
      facets: {
        codecs: string[]
        resolutions: string[]
        projects: { id: string; name: string }[]
        missing: number
        linked: number
        copy: number
      }
    }>(`/api/media/library?${sp.toString()}`)
  },
  scanMediaAvailability: () =>
    request<{ scanned: number; missing: number; restored: number }>('/api/media/availability/scan', { method: 'POST' }),
  getRenderHistory: (projectId: string) =>
    request<{ project_id: string; renders: Record<string, any>[] }>(`/api/projects/${projectId}/render-history`),
  deleteMedia: (projectId: string, assetId: string) =>
    request<{ deleted_id: string; filename: string; original_kept?: boolean }>(`/api/projects/${projectId}/media/${assetId}`, {
      method: 'DELETE',
    }),
  linkMusic: (projectId: string, sourcePath: string) =>
    request<{ filename: string; file: string; managed_path: string; size_bytes: number; duration_s: number; linked: boolean }>(
      `/api/projects/${projectId}/media/music/link`,
      { method: 'POST', body: JSON.stringify({ source_path: sourcePath }) },
    ),
  cancelProxy: (projectId: string, assetId: string) =>
    request<{ cancelled: boolean; status?: ProxyStatus }>(`/api/projects/${projectId}/media/${assetId}/proxy/cancel`, { method: 'POST' }),
  retryProxy: (projectId: string, assetId: string) =>
    request<ProxyStatus>(`/api/projects/${projectId}/media/${assetId}/proxy/retry`, { method: 'POST' }),
  artifactProbe: (artifactId: string) =>
    request<{
      artifact_id: string; type: string; revision_id?: number | null; path: string; size_bytes: number;
      duration_s: number; format_name: string; bit_rate: number; width: number; height: number;
      vcodec: string; pix_fmt: string; fps: number; acodec?: string | null; channels?: number; sample_rate?: number;
    }>(`/api/artifacts/${artifactId}/probe`),
  uploadMusic: async (projectId: string, file: File): Promise<{ filename: string; managed_path: string; size_bytes: number }> => {
    const form = new FormData()
    form.append('file', file)
    const res = await fetchOrThrow(`/api/projects/${projectId}/media/music`, { method: 'POST', body: form })
    const text = await res.text()
    let body: { filename: string; managed_path: string; size_bytes: number } | null = null
    if (text) {
      try { body = JSON.parse(text) } catch { body = null }
    }
    if (!res.ok) {
      const err = parseErrorBody(text, res.status)
      throw new ApiError(res.status, err.code, err.message, 'http')
    }
    if (!body) throw new ApiError(res.status, 'invalid_response', 'The server returned an unexpected response.', 'parse')
    return body
  },
  uploadFootage: (projectId: string, file: File) => {
    const form = new FormData()
    form.append('file', file)
    return request<MediaAsset>(`/api/projects/${projectId}/media/upload`, { method: 'POST', body: form })
  },
  createJob: (projectId: string, body: { job_type: string; options: Record<string, unknown> }) =>
    request<Job>(`/api/projects/${projectId}/jobs`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  listJobs: (projectId: string) =>
    request<{ jobs: Job[] }>(`/api/projects/${projectId}/jobs`),
  getJob: (id: string) => request<Job>(`/api/jobs/${id}`),
  jobLog: async (id: string, offset: number): Promise<{ text: string; size: number }> => {
    const res = await fetchOrThrow(`/api/jobs/${id}/log?offset=${offset}&max_bytes=200000`)
    const text = await res.text()
    if (!res.ok) {
      const err = parseErrorBody(text, res.status)
      throw new ApiError(res.status, err.code, err.message, 'http')
    }
    return { text, size: Number(res.headers.get('X-Log-Size') ?? 0) || 0 }
  },
  cancelJob: (id: string) =>
    request<{ job_id: string }>(`/api/jobs/${id}/cancel`, { method: 'POST' }),
  retryJob: (id: string) => request<Job>(`/api/jobs/${id}/retry`, { method: 'POST' }),
  listArtifacts: (projectId: string) =>
    request<{ artifacts: Artifact[] }>(`/api/projects/${projectId}/artifacts`),
  approve: (
    projectId: string, artifactId: string, decision: 'approved' | 'rejected', notes?: string,
    opts?: { revision_id?: number | null; actor?: string },
  ) =>
    request<Approval>(
      `/api/projects/${projectId}/artifacts/${artifactId}/approve`,
      { method: 'POST', body: JSON.stringify({ decision, notes: notes ?? null, revision_id: opts?.revision_id ?? null, actor: opts?.actor ?? 'user' }) },
    ),
  listApprovals: (projectId: string) =>
    request<{ approvals: Approval[] }>(`/api/projects/${projectId}/approvals`),
  exportArtifact: (projectId: string, artifactId: string, destinationDir: string) =>
    request<{ artifact_id: string; source_artifact_id: string; destination_path: string; size_bytes: number; created_at: string }>(
      `/api/projects/${projectId}/artifacts/${artifactId}/export`,
      { method: 'POST', body: JSON.stringify({ destination_dir: destinationDir }) },
    ),
  qcReport: async (artifactId: string): Promise<Record<string, unknown> | null> => {
    try {
      const res = await fetch(`/api/artifacts/${artifactId}/preview`)
      if (!res.ok) return null
      return await res.json()
    } catch {
      return null
    }
  },
  listProviders: () =>
    request<{ providers: Provider[]; secret_backend: string }>('/api/settings/providers'),
  saveProvider: (
    id: string,
    body: { base_url?: string; model?: string; enabled?: boolean; api_key?: string; clear_key?: boolean; timeout_s?: number; max_retries?: number; supports_vision?: boolean },
  ) => request<Provider>(`/api/settings/providers/${id}`, { method: 'PUT', body: JSON.stringify(body) }),
  deleteProviderKey: (id: string) =>
    request<Provider & { key_removed: boolean }>(`/api/settings/providers/${id}/key`, { method: 'DELETE' }),
  testProvider: (id: string, body: { api_key?: string; timeout?: number }) =>
    request<ProviderTestResult>(`/api/settings/providers/${id}/test`, { method: 'POST', body: JSON.stringify(body) }),
  chat: (projectId: string, message: string, providerId?: string | null) =>
    request<ChatMessage>(`/api/projects/${projectId}/chat`, {
      method: 'POST',
      body: JSON.stringify(providerId ? { message, provider_id: providerId } : { message }),
    }),
  chatHistory: (projectId: string, opts?: { limit?: number; before?: string | null }) => {
    const sp = new URLSearchParams()
    if (opts?.limit) sp.set('limit', String(opts.limit))
    if (opts?.before) sp.set('before', opts.before)
    const qs = sp.toString()
    return request<{
      messages: ChatMessage[]
      has_more: boolean
      older_cursor: string | null
      next_cursor: string | null
      limit: number
    }>(`/api/projects/${projectId}/chat${qs ? `?${qs}` : ''}`)
  },
  executeChatActions: (messageId: string) =>
    request<ChatExecuteResult>(`/api/chat/messages/${messageId}/execute`, { method: 'POST' }),
  dismissChatActions: (messageId: string) =>
    request<{ message_id: string; status: string }>(`/api/chat/messages/${messageId}/dismiss`, { method: 'POST' }),
  publish: (
    projectId: string,
    body: { artifact_id: string; platforms: string[]; mode: string; scheduled_at?: string; title?: string; description?: string; hashtags?: string[] },
  ) => request<PublishJob>(`/api/projects/${projectId}/publish`, { method: 'POST', body: JSON.stringify(body) }),
  listPublishJobs: (projectId: string) =>
    request<{ publish_jobs: PublishJob[] }>(`/api/projects/${projectId}/publish-jobs`),
  retryPublish: (id: string) =>
    request<PublishJob>(`/api/publish-jobs/${id}/retry`, { method: 'POST' }),
  cancelPublish: (id: string) =>
    request<PublishJob>(`/api/publish-jobs/${id}/cancel`, { method: 'POST' }),
  getAppSettings: () => request<AppSettings>('/api/settings/app'),
  saveAppSettings: (body: Partial<AppSettings> | Record<string, unknown>) =>
    request<AppSettings>('/api/settings/app', { method: 'PUT', body: JSON.stringify(body) }),
  getCacheInfo: () => request<{ root: string; total_files: number; total_size_bytes: number; entries: Record<string, { files: number; size_bytes: number; path: string }>; disk_free_bytes: number; disk_total_bytes: number }>('/api/cache'),
  clearCache: (scope: string) => request<{ cleared: string; freed_bytes: number }>('/api/cache/clear', { method: 'POST', body: JSON.stringify({ scope }) }),
  healthDiagnostics: () => request<any>('/api/health/diagnostics'),
  generateCaption: (projectId: string) =>
    request<{ title: string; description: string; hashtags: string[] }>(
      `/api/projects/${projectId}/generate-caption`, { method: 'POST', body: JSON.stringify({}) },
    ),

  getEditPlan: (projectId: string, aspect: string) =>
    request<import('./editor/types').EditPlanResponse>(
      `/api/projects/${projectId}/edit-plan?aspect=${encodeURIComponent(aspect)}`,
    ),
  putEditPlan: (projectId: string, aspect: string, doc: unknown, expectedRevision?: number | null) =>
    request<import('./editor/types').EditPlanResponse>(
      `/api/projects/${projectId}/edit-plan?aspect=${encodeURIComponent(aspect)}`,
      { method: 'PUT', body: JSON.stringify(expectedRevision != null ? { doc, expected_revision: expectedRevision } : doc) },
    ),
  undoEditPlan: (projectId: string, aspect: string) =>
    request<import('./editor/types').EditPlanResponse>(
      `/api/projects/${projectId}/edit-plan/undo?aspect=${encodeURIComponent(aspect)}`,
      { method: 'POST' },
    ),
  redoEditPlan: (projectId: string, aspect: string) =>
    request<import('./editor/types').EditPlanResponse>(
      `/api/projects/${projectId}/edit-plan/redo?aspect=${encodeURIComponent(aspect)}`,
      { method: 'POST' },
    ),
  listMusic: (projectId: string) =>
    request<{ files: MusicFile[] }>(`/api/projects/${projectId}/music`),
  getWaveform: (url: string) => request<WaveformData>(url),
  getAnalysis: (projectId: string, assetId: string) =>
    request<AssetAnalysis>(`/api/projects/${projectId}/media/${assetId}/analysis`),
  refreshAnalysis: (projectId: string, assetId: string) =>
    request<AssetAnalysis>(`/api/projects/${projectId}/media/${assetId}/analysis`, { method: 'POST' }),

  mediaThumbUrl: (projectId: string, assetId: string, t = 0.5) =>
    `/api/projects/${projectId}/media/${assetId}/thumb?t=${Number(t).toFixed(2)}`,
  mediaWaveformUrl: (projectId: string, assetId: string) =>
    `/api/projects/${projectId}/media/${assetId}/waveform`,
  mediaStreamUrl: (projectId: string, assetId: string) =>
    `/api/projects/${projectId}/media/${assetId}/stream`,
  mediaProxyUrl: (projectId: string, assetId: string) =>
    `/api/projects/${projectId}/media/${assetId}/proxy`,
  mediaProxyStatus: (projectId: string, assetId: string) =>
    request<ProxyStatus>(`/api/projects/${projectId}/media/${assetId}/proxy/status`),
  musicStreamUrl: (projectId: string, file: string) =>
    `/api/projects/${projectId}/music/${encodeURIComponent(file)}/stream`,
  musicWaveformUrl: (projectId: string, file: string) =>
    `/api/projects/${projectId}/music/${encodeURIComponent(file)}/waveform`,
}
