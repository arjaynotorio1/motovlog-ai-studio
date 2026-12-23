import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor, fireEvent } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import axe from 'axe-core'

const apiMock = vi.hoisted(() => ({
  getAppSettings: vi.fn(),
  saveAppSettings: vi.fn(),
  getCacheInfo: vi.fn(),
  clearCache: vi.fn(),
  listProviders: vi.fn(),
  saveProvider: vi.fn(),
  deleteProviderKey: vi.fn(),
  testProvider: vi.fn(),
  health: vi.fn(),
  healthDiagnostics: vi.fn(),
  listProjects: vi.fn(),
  createProject: vi.fn(),
  deleteProject: vi.fn(),
  archiveProject: vi.fn(),
  duplicateProject: vi.fn(),
  restoreProject: vi.fn(),
  updateProject: vi.fn(),
  mediaLibrary: vi.fn(),
  scanMediaAvailability: vi.fn(),
  revealMedia: vi.fn(),
  validateRelink: vi.fn(),
  relinkMedia: vi.fn(),
  deleteMedia: vi.fn(),
  importMedia: vi.fn(),
  mediaThumbUrl: (pid: string, aid: string) => `/api/projects/${pid}/media/${aid}/thumb`,
  mediaWaveformUrl: (pid: string, aid: string) => `/api/projects/${pid}/media/${aid}/waveform`,
  musicWaveformUrl: (pid: string, file: string) => `/api/projects/${pid}/music/${file}/waveform`,
}))

vi.mock('../src/api', () => ({ api: apiMock }))

import AppShell from '../src/components/AppShell'
import ProjectsPage from '../src/pages/ProjectsPage'
import FootageLibraryPage from '../src/pages/FootageLibraryPage'
import SettingsPage from '../src/pages/SettingsPage'
import Timeline from '../src/editor/Timeline'

const appSettings = {
  general: {
    theme: 'Dark cinematic', accent: 'Purple', autosave: true, startup_behavior: 'home',
    default_projects_root: 'E:/Reels', confirm_destructive: true,
  },
  editor: {
    default_aspect: '9:16', default_fps: 30, preview_quality: 'proxy-auto', snapping: true,
    timeline_zoom: 32, track_height: 'normal', title_size_px: 72, title_color: '#ffffff',
  },
  storage: { proxy_policy: 'auto', cache_dir: 'E:/cache' },
  performance: { encoder: 'auto', proxy_height: 480, max_parallel_jobs: 1, max_proxy_jobs: 1 },
  camera: { insv_policy: 'reframe-in-insta360-studio', audio_stream: 'first', relink_mode: 'manual-validate' },
  advanced: {
    debug_mode: false,
    feature_flags: {
      export: true, linked_media: true, sse_progress: true, settings_cache: true,
      music_link: true, new_aspects: true,
    },
  },
}

const provider = {
  id: 'zai_glm', display: 'Z.ai GLM', protocol: 'openai_chat',
  default_base_url: 'https://api.z.ai/api/paas/v4', default_model: 'glm-5.3-flash',
  key_url: 'https://z.ai', notes: [], base_url: 'https://api.z.ai/api/paas/v4',
  model: 'glm-5.3-flash', enabled: false, configured: false, api_key_set: false,
  timeout_s: 60, max_retries: 1, supports_vision: true, updated_at: null,
}

function strNow() { return new Date().toISOString() }

async function expectNoAxeViolations(container: HTMLElement) {
  const results = await axe.run(container, {
    rules: {
      'color-contrast': { enabled: false },
    },
  })
  const violations = results.violations.map((v) => ({
    id: v.id,
    impact: v.impact,
    help: v.help,
    nodes: v.nodes.slice(0, 5).map((n) => ({ target: n.target, summary: n.failureSummary })),
  }))
  expect(violations).toEqual([])
}

beforeEach(() => {
  vi.clearAllMocks()
  window.sessionStorage.clear()
  window.localStorage.clear()
  apiMock.getAppSettings.mockResolvedValue(appSettings)
  apiMock.saveAppSettings.mockImplementation(async (patch: any) => ({ ...appSettings, ...patch }))
  apiMock.getCacheInfo.mockResolvedValue({
    root: 'E:/cache', total_files: 1, total_size_bytes: 1024, disk_free_bytes: 1000000,
    entries: {
      thumbs: { files: 1, size_bytes: 1024 },
      waveforms: { files: 0, size_bytes: 0 },
      proxies: { files: 0, size_bytes: 0 },
      analysis: { files: 0, size_bytes: 0 },
    },
  })
  apiMock.clearCache.mockResolvedValue({ cleared: 'all', freed_bytes: 1024 })
  apiMock.listProviders.mockResolvedValue({ providers: [provider], secret_backend: 'Windows Credential Manager' })
  apiMock.health.mockResolvedValue({
    status: 'ok', version: '0.1.0', suite_tools_path: 'suite', projects_root: 'E:/Reels', db_ok: true,
    n8n_webhook_configured: false, timezone: 'Asia/Manila', active_jobs: 0,
    suite_tools_found: true, suite_projects_root_found: true, ffmpeg_found: true, ffprobe_found: true,
    publish_scheduled: 0, publish_failed: 0, publish_overdue: 0,
  })
  apiMock.healthDiagnostics.mockResolvedValue({
    gpu: { nvenc: false, proxy_pipeline: 'libx264-cpu' }, alembic_version: 'd4e5',
  })
  apiMock.listProjects.mockResolvedValue({ projects: [] })
})

afterEach(() => cleanup())

describe('Automated accessibility audit (axe-core)', () => {
  it('AppShell navigation has accessible landmarks and links', async () => {
    const { container } = render(
      <MemoryRouter initialEntries={['/overview']}>
        <Routes>
          <Route path="/overview" element={<AppShell><div><h1>Overview</h1><p>Content</p></div></AppShell>} />
        </Routes>
      </MemoryRouter>,
    )
    await waitFor(() => expect(container.querySelector('main')).toBeTruthy())
    await expectNoAxeViolations(container)
  })

  it('Projects page and New Project modal have no axe violations', async () => {
    const { container } = render(
      <MemoryRouter initialEntries={['/?new=1']}>
        <ProjectsPage />
      </MemoryRouter>,
    )
    await screen.findByRole('dialog', { name: 'New project' })
    await expectNoAxeViolations(container)
  })

  it('Media Library page has no axe violations', async () => {
    apiMock.mediaLibrary.mockResolvedValue({
      items: [{
        asset: {
          id: 'a1', filename: 'clip.mp4', managed_path: 'D:/clip.mp4', storage_mode: 'copy', linked: false,
          missing: false, kind: 'footage', size_bytes: 1000, fingerprint: '1-1',
          probe: { width: 1920, height: 1080, duration: 10, vcodec: 'h264', fps: 30 },
          has_audio: true, warnings: [], created_at: strNow(),
        },
        project: { id: 'p1', name: 'Project One', platform: 'instagram_reels' },
      }],
      total: 1, limit: 24, offset: 0, next_offset: 1,
      facets: {
        codecs: ['h264'], resolutions: ['1920x1080'],
        projects: [{ id: 'p1', name: 'Project One' }], missing: 0, linked: 0, copy: 1,
      },
    })
    apiMock.scanMediaAvailability.mockResolvedValue({ scanned: 1, missing: 0, restored: 0 })
    const { container } = render(
      <MemoryRouter>
        <FootageLibraryPage />
      </MemoryRouter>,
    )
    await screen.findByText('clip.mp4')
    await expectNoAxeViolations(container)
  })

  it('Timeline toolbar and clip controls have no axe violations', async () => {
    const doc = {
      schema_version: 1 as const, aspect: '9:16', width: 1080, height: 1920, fps: 30,
      background: { type: 'color' as const, value: '#000000' },
      framing: { mode: 'fill' as const, zoom: 1, offset_x: 0, offset_y: 0 },
      tracks: [{
        id: 'trk_v', kind: 'video' as const, name: 'V1 Video', locked: false, hidden: false, muted: false,
        volume: 1, opacity: 1, duck: false,
        clips: [{
          id: 'clip_v', kind: 'media' as const, asset_id: 'a1', name: 'Road.mp4', in_s: 0,
          timeline_start_s: 0, duration_s: 4, volume: 1, opacity: 1,
          transform: { x: 0, y: 0, scale: 1 }, effects: [],
        }],
      }],
    }
    const noop = () => {}
    const { container } = render(
      <Timeline
        projectId="p1" doc={doc} time={0} playing={false} selectedClipId="clip_v"
        assetDur={{ a1: 10 }} musicDur={{}} canUndo canRedo={false}
        onSeek={noop} onSelectClip={noop} onCommit={noop} onUndo={noop} onRedo={noop}
        onSplit={noop} onDuplicate={noop} onDeleteClip={noop} onAddTitle={noop}
        onAddTrack={noop} onRemoveTrack={noop} onToggleTrack={noop} onTrackVolume={noop}
        onDropAsset={noop} onDropMusic={noop} onEditTitle={noop}
      />,
    )
    await expectNoAxeViolations(container)
  })

  it('Settings tabs have no axe violations', async () => {
    const { container } = render(
      <MemoryRouter initialEntries={['/settings']}>
        <SettingsPage />
      </MemoryRouter>,
    )
    await screen.findByRole('heading', { level: 1, name: 'Settings' })
    for (const tab of ['General', 'Editor Defaults', 'Storage & Cache', 'Performance', 'Camera & Media', 'AI Providers', 'Advanced']) {
      fireEvent.click(screen.getByRole('tab', { name: tab }))
      await waitFor(() => expect(container.firstChild).toBeTruthy())
      await expectNoAxeViolations(container)
    }
  })
})
