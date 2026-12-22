import type { MediaAsset } from '../api'

function fmtClock(sec: number): string {
  const s = Math.max(0, Math.round(sec))
  const m = Math.floor(s / 60)
  return `${m}:${String(s % 60).padStart(2, '0')}`
}

export default function TimelinePreview({ assets }: { assets: MediaAsset[] }) {
  const durations = assets.map((a) => Number(a.probe?.duration ?? 0) || 0)
  const total = durations.reduce((s, d) => s + d, 0)
  const tickCount = 7
  const ticks = total > 0 ? Array.from({ length: tickCount }, (_, i) => (total * i) / (tickCount - 1)) : []

  return (
    <section className="tl" aria-label="Timeline preview">
      <div className="tl-head">
        <span className="panel-title">Timeline preview</span>
        <span
          className="chip"
          title="The deterministic pipeline renders the cut; the timeline is a read-only preview of real source clips"
        >
          Read-only preview
        </span>
      </div>

      {assets.length === 0 ? (
        <p className="muted small tl-empty">No clips yet — import footage to see the source timeline.</p>
      ) : (
        <div className="tl-tracks">
          <div className="tl-ruler-row">
            <span className="tl-track-label muted small">Source</span>
            <div className="tl-ruler">
              {ticks.map((t, i) => (
                <span
                  key={i}
                  className="tl-tick"
                  style={{ left: `${(i / (ticks.length - 1)) * 100}%` }}
                >
                  {fmtClock(t)}
                </span>
              ))}
            </div>
          </div>

          <div className="tl-track">
            <span className="tl-track-label">
              <b>V1</b> Video
            </span>
            <div className="tl-track-blocks">
              {assets.map((a, i) => (
                <div
                  key={a.id}
                  className="tl-block"
                  style={{ flexGrow: Math.max(durations[i], 0.5) }}
                  title={`${a.filename} — ${fmtClock(durations[i])}`}
                >
                  <span className="tl-block-thumb" aria-hidden="true">
                    <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="1.5">
                      <rect x="3" y="5" width="18" height="14" rx="2" />
                      <path d="M3 9h18M8 5l-2 4M13 5l-2 4M18 5l-2 4" />
                    </svg>
                  </span>
                  <span className="tl-block-name">{a.filename}</span>
                  <em className="tl-block-dur">{fmtClock(durations[i])}</em>
                </div>
              ))}
            </div>
          </div>

          <div className="tl-track">
            <span className="tl-track-label">
              <b>A1</b> Natural audio
            </span>
            <div className="tl-track-blocks">
              {assets.map((a, i) => (
                <div
                  key={a.id}
                  className={`tl-block tl-audio ${a.has_audio === false ? 'no-audio' : ''}`}
                  style={{ flexGrow: Math.max(durations[i], 0.5) }}
                  title={a.has_audio === false ? 'This clip has no audio track' : `${a.filename} — natural audio`}
                >
                  {a.has_audio === false ? (
                    <em>no audio</em>
                  ) : (
                    <span className="tl-audio-bar" aria-hidden="true" />
                  )}
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      <p className="muted small tl-note">
        Prototype preview: clips are shown in import order from real media records. Trimming, re-sequencing, titles,
        effects and timeline playback are not implemented — the deterministic pipeline (run_fast) renders the cut from
        the render options.
      </p>
    </section>
  )
}
