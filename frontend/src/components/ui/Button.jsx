import React from 'react'
import { Loader2 } from 'lucide-react'
import { cn } from '../../utils/helpers'

const LOOKS = {
  primary: 'bg-signal border-signal text-white',
  secondary: 'bg-fill border-transparent text-fg',
  destroy: 'bg-[#B3202A] border-[#B3202A] text-white',
  danger: 'bg-transparent border-line text-fault',
  quiet: 'bg-transparent border-transparent text-dim',
}

// Hover and focus come from `.plate`: the control turns into a white plate with ink on it.
const Button = ({ look = 'secondary', icon: _Icon, busy, small, className, labelClassName, children, disabled, ...props }) => (
  <button
    type="button"
    disabled={disabled || busy}
    className={cn(
      'plate inline-flex items-center justify-center border rounded-control font-display font-bold disabled:opacity-50',
      small ? 'min-h-[2.5rem] px-3.5 text-base' : 'min-h-[3rem] px-5 text-lg',
      LOOKS[look], className
    )}
    {...props}
  >
    {(busy || _Icon) && (busy ? <Loader2 className="w-5 h-5 shrink-0 animate-spin" /> : <_Icon className="w-5 h-5 shrink-0" />)}
    {children && <span className={cn('min-w-0', (busy || _Icon) && 'ml-2.5', labelClassName)}>{children}</span>}
  </button>
)

export const IconButton = ({ icon: _Icon, label, look = 'secondary', on, className, iconClassName, ...props }) => (
  <button
    type="button"
    aria-label={label}
    title={label}
    className={cn('plate inline-flex items-center justify-center shrink-0 w-12 h-12 border rounded-control disabled:opacity-40', LOOKS[look], on && 'is-on', className)}
    {...props}
  >
    <_Icon className={cn('w-6 h-6', iconClassName)} />
  </button>
)

export default Button
