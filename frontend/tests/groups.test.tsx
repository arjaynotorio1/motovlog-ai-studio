import { useState } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach } from 'vitest'

vi.mock('../src/api', () => ({
  api: {
    mediaWaveformUrl: (pid: string, aid: string) => `/api/projects/${pid}/media/${aid}/waveform`,
    musicWaveformUrl: (pid: string, file: string) => `/api/projects/${pid}/music/${file}/waveform`,
    mediaThumbUrl: (pid: string, aid: string, t: number) => `/api/projects/${pid}/media/${aid}/thumb?t=${t}`,
  },
}))

import Timeline from '../src/editor/Timeline'
import type { PlanDoc } from '../src/editor/types'

const baseDoc: PlanDoc = {
  schema_version: 1,
  aspect: '9:16',
  width: 1080,
  height: 1920,
  fps: 30,
  background: { type: 'color', value: '#000000' },
  framing: { mode: 'fill', zoom: 1, offset_x: 0, offset_y: 0 },
  tracks: [
    {
      id: 'trk_v', kind: 'video', name: 'V1 Video', locked: false, hidden: false, muted: false,
      volume: 1, opacity: 1, duck: false,
      clips: [{
        id: 'clip_v', kind: 'media', asset_id: 'a1', name: 'Road.mp4', in_s: 0,
        timeline_start_s: 0, duration_s: 4, volume: 1, opacity: 1,
        transform: { x: 0, y: 0, scale: 1 }, effects: [],
      }],
    },
    {
      id: 'trk_o', kind: 'overlay', name: 'V2 Overlay', locked: false, hidden: false, muted: false,
      volume: 1, opacity: 1, duck: false,
      clips: [{
        id: 'clip_o', kind: 'media', asset_id: 'a2', name: 'Logo.mp4', in_s: 0,
        timeline_start_s: 0, duration_s: 4, volume: 1, opacity: 1,
        transform: { x: 0, y: 0, scale: 1 }, effects: [],
      }],
    },
  ],
}

afterEach(() => cleanup())

describe('Manual clip grouping (R050)', () => {
  it('Ctrl-click selects multiple clips, Group persists group_id, Ungroup clears it', () => {
    const commits: { label: string; doc: PlanDoc }[] = []
    function Harness() {
      const [doc, setDoc] = useState<PlanDoc>(baseDoc)
      const [selected, setSelected] = useState<string | null>(null)
      return (
        <Timeline
          projectId="p1"
          doc={doc}
          time={0}
          playing={false}
          selectedClipId={selected}
          assetDur={{ a1: 10, a2: 10 }}
          musicDur={{}}
          canUndo
          canRedo={false}
          onSeek={() => {}}
          onSelectClip={setSelected}
          onCommit={(next, label) => {
            commits.push({ label, doc: next })
            setDoc(next)
          }}
          onUndo={() => {}}
          onRedo={() => {}}
          onSplit={() => {}}
          onDuplicate={() => {}}
          onDeleteClip={() => {}}
          onAddTitle={() => {}}
          onAddTrack={() => {}}
          onRemoveTrack={() => {}}
          onToggleTrack={() => {}}
          onTrackVolume={() => {}}
          onDropAsset={() => {}}
          onDropMusic={() => {}}
          onEditTitle={() => {}}
        />
      )
    }
    const { container } = render(<Harness />)
    const clipV = container.querySelector('[data-clip-id="clip_v"]') as HTMLElement
    const clipO = container.querySelector('[data-clip-id="clip_o"]') as HTMLElement
    expect(clipV && clipO).toBeTruthy()

    fireEvent.pointerDown(clipV, { button: 0, ctrlKey: true })
    fireEvent.pointerDown(clipO, { button: 0, ctrlKey: true })
    const groupBtn = screen.getByRole('button', { name: 'Group' }) as HTMLButtonElement
    expect(groupBtn.disabled).toBe(false)
    fireEvent.click(groupBtn)
    expect(commits).toHaveLength(1)
    expect(commits[0].label).toContain('Group 2')
    const groupedClips = commits[0].doc.tracks.flatMap((t) => t.clips)
    const gid = groupedClips[0].group_id
    expect(gid).toBeTruthy()
    expect(groupedClips.every((c) => c.group_id === gid)).toBe(true)
    expect(container.querySelectorAll('.nle-clip.grouped').length).toBe(2)

    fireEvent.click(screen.getByRole('button', { name: 'Ungroup' }))
    expect(commits).toHaveLength(2)
    expect(commits[1].label).toContain('Ungroup')
    expect(commits[1].doc.tracks.flatMap((t) => t.clips).every((c) => !c.group_id)).toBe(true)
  })
})
