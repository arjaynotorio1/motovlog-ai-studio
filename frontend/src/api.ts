export class ApiError extends Error {
  code: string
  status: number
  constructor(status: number, code: string, message: string) {
    super(message)
    this.status = status
    this.code = code
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const isForm = init?.body instanceof FormData
  const res = await fetch(path, {
    headers: init?.body && !isForm ? { 'Content-Type': 'application/json' } : undefined,
    ...init,
  })
  if (res.status === 204) return undefined as T
  let body: any = null
  try {
    body = await res.json()
  } catch {
    body = null
  }
  if (!res.ok) {
    const err = body?.error ?? { code: 'unknown', message: `HTTP ${res.status}` }
    throw new ApiError(res.status, err.code, err.message)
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

export interface ProxyStatus {
  needs_proxy: boolean
  state: 'not_needed' | 'missing' | 'queued' | 'running' | 'ready' | 'failed'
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
  stages: StageRun[]
}

export interface Artifact {
  id: string
  project_id: string
  job_id: string | null
  type: string
  path: string
  validation: string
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

export interface ChatAction {
  type: string
  applied?: boolean
  failed?: boolean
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
  status: 'proposed' | 'executed' | 'dismissed' | 'none' | string
  warnings: string[]
  tool_trail?: ToolTrailEntry[]
  created_at: string
}

export interface ChatExecuteResult {
  message_id: string
  status: string
  jobs: { job_id: string; job_type: string }[]
  results: { type: string; ok: boolean; summary?: string; result?: Record<string, unknown> }[]
  project_deleted?: boolean
}

export interface MusicFile {
  file: string
  size_bytes: number
}

export interface WaveformData {
  peaks: number[]
  sample_rate: number
  duration_s: number
}

export interface AssetAnalysis {
  asset_id: string
  filename: string
  duration_s: number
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
  generated_at: string
}

export interface PublishResult {
  platform: string
  state: string
  external_id: string | null
  detail: string | null
  updated_at: string
}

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
  createProject: (body: { name: string; platform: string; duration_s: number }) =>
    request<Project>('/api/projects', { method: 'POST', body: JSON.stringify(body) }),
  getProject: (id: string) => request<Project>(`/api/projects/${id}`),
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
  listMedia: (projectId: string) =>
    request<{ assets: MediaAsset[] }>(`/api/projects/${projectId}/media`),
  deleteMedia: (projectId: string, assetId: string) =>
    request<{ deleted_id: string; filename: string; original_kept?: boolean }>(`/api/projects/${projectId}/media/${assetId}`, {
      method: 'DELETE',
    }),
  uploadMusic: async (projectId: string, file: File): Promise<{ filename: string; managed_path: string; size_bytes: number }> => {
    const form = new FormData()
    form.append('file', file)
    const res = await fetch(`/api/projects/${projectId}/media/music`, { method: 'POST', body: form })
    let body: any = null
    try {
      body = await res.json()
    } catch {
      body = null
    }
    if (!res.ok) {
      const err = body?.error ?? { code: 'unknown', message: `HTTP ${res.status}` }
      throw new ApiError(res.status, err.code, err.message)
    }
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
    const res = await fetch(`/api/jobs/${id}/log?offset=${offset}&max_bytes=200000`)
    const text = await res.text()
    return { text, size: Number(res.headers.get('X-Log-Size') ?? 0) }
  },
  cancelJob: (id: string) =>
    request<{ job_id: string }>(`/api/jobs/${id}/cancel`, { method: 'POST' }),
  retryJob: (id: string) => request<Job>(`/api/jobs/${id}/retry`, { method: 'POST' }),
  listArtifacts: (projectId: string) =>
    request<{ artifacts: Artifact[] }>(`/api/projects/${projectId}/artifacts`),
  approve: (projectId: string, artifactId: string, decision: 'approved' | 'rejected', notes?: string) =>
    request<Approval>(
      `/api/projects/${projectId}/artifacts/${artifactId}/approve`,
      { method: 'POST', body: JSON.stringify({ decision, notes: notes ?? null }) },
    ),
  listApprovals: (projectId: string) =>
    request<{ approvals: Approval[] }>(`/api/projects/${projectId}/approvals`),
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
    body: { base_url?: string; model?: string; enabled?: boolean; api_key?: string; clear_key?: boolean },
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
  chatHistory: (projectId: string) =>
    request<{ messages: ChatMessage[] }>(`/api/projects/${projectId}/chat`),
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
  generateCaption: (projectId: string) =>
    request<{ title: string; description: string; hashtags: string[] }>(
      `/api/projects/${projectId}/generate-caption`, { method: 'POST', body: JSON.stringify({}) },
    ),

  getEditPlan: (projectId: string, aspect: string) =>
    request<import('./editor/types').EditPlanResponse>(
      `/api/projects/${projectId}/edit-plan?aspect=${encodeURIComponent(aspect)}`,
    ),
  putEditPlan: (projectId: string, aspect: string, doc: unknown) =>
    request<import('./editor/types').EditPlanResponse>(
      `/api/projects/${projectId}/edit-plan?aspect=${encodeURIComponent(aspect)}`,
      { method: 'PUT', body: JSON.stringify(doc) },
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
