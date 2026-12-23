import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

function luminance(hex: string): number {
  const v = hex.replace('#', '')
  const parts = [0, 2, 4].map((i) => parseInt(v.slice(i, i + 2), 16) / 255)
  const lin = parts.map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
  return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2]
}
function contrast(a: string, b: string): number {
  const [l1, l2] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (l1 + 0.05) / (l2 + 0.05)
}

describe('design system tokens and contrast QA', () => {
  const css = readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8')
  it('keeps required dark palette tokens and spacing/radius/focus tokens', () => {
    for (const token of ['--bg: #0d1018', '--panel: #171b27', '--panel2: #1d2333', '--border: #2b3142', '--accent: #8b5cf6']) {
      expect(css).toContain(token)
    }
    expect(css).toMatch(/--space-1: 4px/)
    expect(css).toMatch(/--radius-md: 8px/)
    expect(css).toMatch(/--focus-ring:/)
  })
  it('provides theme variants and WCAG text/accent contrast', () => {
    expect(css).toContain(':root[data-theme="midnight-blue"]')
    expect(css).toContain(':root[data-theme="high-contrast"]')
    expect(css).toContain(':root[data-accent="teal"]')
    expect(css).toContain(':root[data-accent="amber"]')
    expect(contrast('#f4f6fb', '#0d1018')).toBeGreaterThanOrEqual(7)
    expect(contrast('#f4f6fb', '#171b27')).toBeGreaterThanOrEqual(7)
    expect(contrast('#8b93a7', '#171b27')).toBeGreaterThanOrEqual(3)
    expect(contrast('#8b5cf6', '#0d1018')).toBeGreaterThanOrEqual(3)
  })
})
