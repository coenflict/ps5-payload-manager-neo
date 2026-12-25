import React, { useState } from 'react'
import { cn } from '../../utils/helpers'
import { payloadInitials } from '../../utils/payloadInitials'

// The payload's own icon, or a flat tile with its initials. The letters are SVG
// so they scale with whatever size the caller gives the tile.
const PayloadIcon = ({ icon, name, className }) => {
  const [failedIcon, setFailedIcon] = useState(null)
  const isDataUri = typeof icon === 'string' && icon.startsWith('data:image/')

  if (isDataUri && failedIcon !== icon) {
    return (
      <div className={cn('rounded-control overflow-hidden shrink-0 bg-fill', className)}>
        <img src={icon} alt="" className="w-full h-full object-cover" onError={() => setFailedIcon(icon)} />
      </div>
    )
  }

  return (
    <div data-icon-fallback aria-hidden="true" className={cn('rounded-control overflow-hidden shrink-0 bg-line text-fg', className)}>
      <svg viewBox="0 0 64 64" className="block w-full h-full font-display font-bold" fill="currentColor">
        <text x="32" y="42.5" textAnchor="middle" fontSize="32">{payloadInitials(name)}</text>
      </svg>
    </div>
  )
}

export default PayloadIcon
