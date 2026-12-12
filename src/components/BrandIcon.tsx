import type { SimpleIcon } from 'simple-icons'
import { cn } from '@/lib/utils'

// Official brand logo from simple-icons. Near-black logos use the text color so they show in dark mode.
export default function BrandIcon({ icon, className }: { icon: SimpleIcon; className?: string }) {
  const r = parseInt(icon.hex.slice(0, 2), 16)
  const g = parseInt(icon.hex.slice(2, 4), 16)
  const b = parseInt(icon.hex.slice(4, 6), 16)
  const nearBlack = r + g + b < 120

  return (
    <svg role="img" viewBox="0 0 24 24" fill={nearBlack ? 'currentColor' : `#${icon.hex}`} className={cn('size-5', className)}>
      <title>{icon.title}</title>
      <path d={icon.path} />
    </svg>
  )
}
