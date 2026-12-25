import React, { useRef, useState, useEffect } from 'react'
import { Timer, Usb } from 'lucide-react'
import { cn, parsePayloadName, cleanDisplayName } from '../../utils/helpers'
import { useTranslation } from 'react-i18next'

// One line that scrolls on hover or focus when it does not fit, or two lines with `wrap`.
const PayloadName = ({ path = '', version: repoVersion, className, versionClassName, stacked = false, hideIcon = false, lastUpdate = null, hideVersion = false, centered = false, wrap = false, displayName: metaDisplayName = null }) => {
  const { t } = useTranslation()
  const safePath = typeof path === 'string' ? path : ''
  let { displayName, version, isDelay, delaySeconds } = parsePayloadName(safePath)
  const isUsb = Boolean(safePath && safePath.startsWith('/mnt/usb'))

  if (metaDisplayName) displayName = metaDisplayName

  const activeVersion = repoVersion || version
  if (displayName && activeVersion) displayName = cleanDisplayName(displayName, activeVersion)

  if (repoVersion) version = repoVersion
  if (hideVersion) version = null
  if (isDelay) displayName = t("autoload.delay_item", "Delay ({{seconds}}s)", { seconds: delaySeconds || 1 })

  const containerRef = useRef(null)
  const textRef = useRef(null)
  const [scrollAmount, setScrollAmount] = useState(0)

  useEffect(() => {
    let active = true
    const checkOverflow = () => {
      if (active && containerRef.current && textRef.current) {
        const overflow = textRef.current.scrollWidth - containerRef.current.clientWidth
        setScrollAmount(overflow > 0 ? overflow : 0)
      }
    }
    checkOverflow()
    // The display face is narrower than its fallback: measure again once it is there.
    document.fonts?.ready?.then(checkOverflow)
    window.addEventListener('resize', checkOverflow)
    return () => { active = false; window.removeEventListener('resize', checkOverflow) }
  }, [displayName, wrap])

  return (
    <div className={cn("flex min-w-0 flex-1 w-full font-display font-bold", stacked ? "flex-col items-stretch" : "items-center space-x-3", className)}>
      <div className="flex items-center space-x-2 min-w-0 flex-1">
        {isDelay && !hideIcon && <Timer className="w-5 h-5 text-dim shrink-0" />}
        {isUsb && !hideIcon && <Usb className="w-5 h-5 text-dim shrink-0" />}
        {wrap ? <div className={cn('min-w-0 flex-1 leading-tight line-clamp-2 break-words', centered && 'text-center')}>{displayName}</div> : (
          <div className="overflow-hidden min-w-0 flex-1 relative" ref={containerRef}>
            <div className={cn(
              "truncate leading-tight",
              centered ? "text-center" : "text-left",
              scrollAmount > 0 && "group-hover:opacity-0 group-focus-within:opacity-0"
            )}>
              {displayName}
            </div>
            {/* The same text once more, whole: it scrolls while the element is hovered or focused. */}
            <div
              ref={textRef}
              aria-hidden="true"
              className={cn(
                "absolute top-0 left-0 text-left leading-tight whitespace-nowrap inline-block opacity-0",
                scrollAmount > 0 ? "group-hover:opacity-100 group-focus-within:opacity-100 animate-marquee" : "pointer-events-none"
              )}
              style={{ '--scroll-amount': `${scrollAmount}px` }}
            >
              {displayName}
            </div>
          </div>
        )}
      </div>
      {(version || lastUpdate) && (
        <div className={cn("flex flex-wrap items-center font-sans font-semibold text-sm text-dim shrink-0", stacked && "mt-1")}>
          {version && <span className={cn(stacked ? "mr-3" : "px-2 py-0.5 rounded-md bg-fill", versionClassName)}>{version}</span>}
          {lastUpdate && <span className="font-normal text-faint">{lastUpdate}</span>}
        </div>
      )}
    </div>
  )
}

export default PayloadName
