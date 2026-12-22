import { api } from '../api'
import type { Approval, Artifact, Job, MediaAsset, Project } from '../api'

export interface ProjectBundle {
  project: Project
  media: MediaAsset[]
  jobs: Job[]
  artifacts: Artifact[]
  approvals: Approval[]
}

export async function loadProjectBundles(): Promise<ProjectBundle[]> {
  const { projects } = await api.listProjects()
  const bundles = await Promise.all(
    projects.map(async (project) => {
      const [m, j, a, ap] = await Promise.all([
        api.listMedia(project.id).catch(() => ({ assets: [] as MediaAsset[] })),
        api.listJobs(project.id).catch(() => ({ jobs: [] as Job[] })),
        api.listArtifacts(project.id).catch(() => ({ artifacts: [] as Artifact[] })),
        api.listApprovals(project.id).catch(() => ({ approvals: [] as Approval[] })),
      ])
      return {
        project,
        media: m.assets,
        jobs: j.jobs,
        artifacts: a.artifacts,
        approvals: ap.approvals,
      }
    }),
  )
  return bundles
}

export function latestFinal(artifacts: Artifact[]): Artifact | undefined {
  return [...artifacts]
    .filter((a) => a.type === 'final_video')
    .sort((a, b) => b.created_at.localeCompare(a.created_at))[0]
}

export function latestApproval(approvals: Approval[], artifactId: string | undefined): Approval | undefined {
  if (!artifactId) return undefined
  return approvals.find((ap) => ap.artifact_id === artifactId)
}

export type Tone = 'green' | 'amber' | 'red' | 'purple' | 'gray'

export interface DerivedState {
  label: string
  tone: Tone
}

export function deriveProductionState(b: ProjectBundle): DerivedState {
  if (b.project.archived_at) return { label: 'Archived', tone: 'gray' }
  const active = b.jobs.some((j) => j.status === 'queued' || j.status === 'running')
  if (active) return { label: 'In Progress', tone: 'purple' }
  const final = latestFinal(b.artifacts)
  if (final) {
    const exported = b.artifacts.some((a) => (a.type === 'exported_video') && ((a as any).source_artifact_id === final.id))
    const ap = latestApproval(b.approvals, final.id)
    if (ap?.decision === 'approved' && exported) return { label: 'Exported', tone: 'green' }
    if (ap?.decision === 'approved') return { label: 'Approved', tone: 'green' }
    if (ap?.decision === 'rejected') return { label: 'Changes Requested', tone: 'red' }
    return { label: 'For Review', tone: 'amber' }
  }
  if (b.media.length > 0) return { label: 'In Progress', tone: 'purple' }
  if (b.project.status === 'ready') return { label: 'Draft', tone: 'purple' }
  if (b.project.status === 'error') return { label: 'Error', tone: 'red' }
  return { label: b.project.status, tone: 'gray' }
}

export const PLATFORM_LABELS: Record<string, string> = {
  instagram_reels: 'Instagram Reels',
  youtube_shorts: 'YouTube Shorts',
  tiktok: 'TikTok',
  youtube: 'YouTube',
}

export function platformLabel(platform: string): string {
  return PLATFORM_LABELS[platform] ?? platform
}

export const JOB_TYPE_LABELS: Record<string, string> = {
  fast_reel: 'Fast reel render',
  qc_check: 'Quality check',
}

export function jobTypeLabel(jobType: string): string {
  return JOB_TYPE_LABELS[jobType] ?? jobType
}

export function fmtBytes(n: number | null | undefined): string {
  if (n == null) return '—'
  if (n > 1e9) return `${(n / 1e9).toFixed(2)} GB`
  if (n > 1e6) return `${(n / 1e6).toFixed(1)} MB`
  if (n > 1e3) return `${(n / 1e3).toFixed(0)} KB`
  return `${n} B`
}

export function fmtDate(iso: string | undefined | null): string {
  if (!iso) return '—'
  try {
    return new Date(iso).toLocaleString(undefined, {
      year: 'numeric',
      month: 'short',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    })
  } catch {
    return iso
  }
}

export function fmtAgo(iso: string | undefined | null): string {
  if (!iso) return '—'
  const t = new Date(iso).getTime()
  if (Number.isNaN(t)) return iso
  const sec = Math.max(0, Math.round((Date.now() - t) / 1000))
  if (sec < 60) return `${sec}s ago`
  const min = Math.round(sec / 60)
  if (min < 60) return `${min}m ago`
  const hr = Math.round(min / 60)
  if (hr < 24) return `${hr}h ago`
  return fmtDate(iso)
}
