import { useEffect, useRef, useState } from 'react'
import { api } from '../api'
import type { WaveformData } from '../api'

const waveCache = new Map<string, Promise<WaveformData | null>>()

function loadWave(url: string): Promise<WaveformData | null> {
  let p = waveCache.get(url)
  if (!p) {
    p = fetch(url)
      .then((r) => (r.ok ? (r.json() as Promise<WaveformData>) : null))
      .catch(() => null)
    waveCache.set(url, p)
  }
  return p
}

export function useElementWidth<T extends HTMLElement>(): [React.RefObject<T | null>, number] {
  const ref = useRef<T | null>(null)
  const [width, setWidth] = useState(0)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    const update = () => setWidth(el.getBoundingClientRect().width)
    update()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return [ref, width]
}

export function Waveform({
  url,
  inS,
  durationS,
  color,
  dim,
}: {
  url: string
  inS: number
  durationS: number
  color: string
  dim?: boolean
}) {
  const [ref, width] = useElementWidth<HTMLDivElement>()
  const canvasRef = useRef<HTMLCanvasElement | null>(null)
  const [height, setHeight] = useState(0)

  useEffect(() => {
    const el = ref.current
    if (!el) return
    const update = () => setHeight(el.getBoundingClientRect().height)
    update()
    if (typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(update)
    ro.observe(el)
    return () => ro.disconnect()
  }, [ref])

  useEffect(() => {
    let cancelled = false
    loadWave(url).then((data) => {
      if (cancelled) return
      const canvas = canvasRef.current
      if (!canvas) return
      const w = Math.max(1, Math.round(width))
      const h = Math.max(1, Math.round(height))
      const dpr = Math.min(2, window.devicePixelRatio || 1)
      canvas.width = Math.round(w * dpr)
      canvas.height = Math.round(h * dpr)
      const ctx = canvas.getContext('2d')
      if (!ctx) return
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      ctx.clearRect(0, 0, w, h)
      if (!data || !data.peaks || data.peaks.length === 0) return
      const total = data.duration_s > 0 ? data.duration_s : data.peaks.length
      const barW = 2
      const gap = 1
      const step = barW + gap
      const n = Math.max(1, Math.floor(w / step))
      ctx.fillStyle = color
      ctx.globalAlpha = dim ? 0.45 : 0.9
      for (let i = 0; i < n; i++) {
        const frac = (i + 0.5) / n
        const t = inS + frac * durationS
        const idx = Math.min(data.peaks.length - 1, Math.max(0, Math.floor((t / total) * data.peaks.length)))
        const peak = Math.max(0.04, Math.min(1, data.peaks[idx] ?? 0))
        const bh = Math.max(2, peak * (h - 4))
        const x = i * step
        const y = (h - bh) / 2
        ctx.fillRect(x, y, barW, bh)
      }
    })
    return () => {
      cancelled = true
    }
  }, [url, inS, durationS, color, dim, width, height])

  return (
    <div ref={ref} className="nle-wave">
      <canvas ref={canvasRef} style={{ width: '100%', height: '100%', display: 'block' }} />
    </div>
  )
}

export function Filmstrip({
  projectId,
  assetId,
  inS,
  durationS,
}: {
  projectId: string
  assetId: string
  inS: number
  durationS: number
}) {
  const [ref, width] = useElementWidth<HTMLDivElement>()
  const count = Math.max(1, Math.min(8, Math.round(width / 64) || 2))
  const times: number[] = []
  for (let i = 0; i < count; i++) {
    times.push(Number((inS + ((i + 0.5) * durationS) / count).toFixed(2)))
  }
  return (
    <div ref={ref} className="nle-filmstrip" aria-hidden="true">
      {times.map((t, i) => (
        <img
          key={`${i}-${t}`}
          src={api.mediaThumbUrl(projectId, assetId, t)}
          alt=""
          draggable={false}
          loading="lazy"
        />
      ))}
    </div>
  )
}
