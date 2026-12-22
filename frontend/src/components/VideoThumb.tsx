import { useEffect, useRef } from 'react'

interface Props {
  src: string
  className?: string
  seekSeconds?: number
}

export default function VideoThumb({ src, className, seekSeconds = 0.5 }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null)

  useEffect(() => {
    const canvas = canvasRef.current
    if (!canvas) return
    let cancelled = false
    const video = document.createElement('video')
    video.muted = true
    video.playsInline = true
    video.preload = 'auto'

    const draw = () => {
      if (cancelled) return
      try {
        const ctx = canvas.getContext('2d')
        if (!ctx || !video.videoWidth) return
        canvas.width = video.videoWidth
        canvas.height = video.videoHeight
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height)
      } catch {
        /* drawing unavailable */
      }
    }
    const onLoaded = () => {
      const target = Math.min(seekSeconds, Math.max(0, (video.duration || 1) - 0.1))
      if (target > 0) video.currentTime = target
      else draw()
    }
    video.addEventListener('loadeddata', onLoaded)
    video.addEventListener('seeked', draw)
    video.src = src
    video.load()
    return () => {
      cancelled = true
      video.removeEventListener('loadeddata', onLoaded)
      video.removeEventListener('seeked', draw)
      video.removeAttribute('src')
      video.load()
    }
  }, [src, seekSeconds])

  return <canvas ref={canvasRef} className={className} aria-hidden="true" />
}
