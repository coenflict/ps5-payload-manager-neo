import React from 'react'
import { cn } from '../../utils/helpers'

// One stretch of a sequence's line. Dark until `tone` lights it, from the top down to `fill` (0 to 1).
// Stretches of neighbouring rows touch, so together they read as a single line. `glow` adds the seam's halo.
const LightTrack = ({ tone = 'ok', fill = 1, glow, className, fillClassName, ...props }) => (
  <span aria-hidden="true" className={cn('relative block shrink-0 self-stretch w-1.5 bg-line', className)}>
    <span
      className={cn('seam block !absolute !z-0 top-0 left-0 !w-full !m-0', glow && 'seam-v', fillClassName)}
      data-tone={tone}
      data-light-fill
      style={{ height: `${Math.max(0, Math.min(1, fill)) * 100}%` }}
      {...props}
    />
  </span>
)

export default LightTrack
