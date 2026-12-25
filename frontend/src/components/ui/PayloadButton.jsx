import React from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowLeft, ArrowRight, Check, Star, Trash2, Usb } from 'lucide-react'
import PayloadName from './PayloadName'
import PayloadIcon from './PayloadIcon'
import Status, { Chip } from './Status'
import { IconButton } from './Button'
import { cn, formatSourceTag } from '../../utils/helpers'

// A launch tile. `mode` changes what choosing it does: null launches, 'favorites'
// adds or removes the favorite, 'remove' deletes. The second line then says so.
const PayloadButton = ({
  path = '', name, version, icon, showIcon = true, sourceName, isUsb, large,
  mode = null, isFavorite, isLaunched, isLoading, onClick, onMove, canMoveLeft, canMoveRight,
}) => {
  const { t } = useTranslation()
  const tall = large && showIcon
  const action = mode === 'favorites' ? {
    icon: Star, text: isFavorite ? t("app.dashboard.favorite_in", "In favorites") : t("app.dashboard.favorite_add", "Add to favorites"),
  } : mode === 'remove' && !isUsb ? { icon: Trash2, text: t("app.dashboard.remove_action", "Remove"), danger: true } : null

  const detail = isLoading ? <Status tone="working">{t("app.loading.title", "Launching")}</Status>
    : action ? (
      <span className={cn('flex items-center min-w-0 font-semibold', tall && 'text-sm sm:text-base', action.danger ? 'text-fault' : 'text-dim')}>
        <action.icon className={cn('w-5 h-5 mr-2 shrink-0', mode === 'favorites' && isFavorite && 'fill-current')} />
        <span className="truncate">{action.text}</span>
      </span>
    ) : (
      <span className="flex items-center min-w-0 text-dim">
        {version && <span className={cn('truncate mr-2.5', version.length < 12 && 'shrink-0')}>{version}</span>}
        {isUsb && <span className="flex items-center shrink-0 mr-2.5"><Usb className="w-5 h-5 mr-1" />{t("app.dashboard.on_usb", "On USB")}</span>}
        {sourceName && !isUsb && <Chip title={sourceName} className={cn('min-w-0 mr-2.5', tall && 'hidden sm:inline-flex')}>{formatSourceTag(sourceName)}</Chip>}
        {isLaunched && (
          <span className="shrink-0 text-faint" title={t("app.dashboard.launched_tooltip", "Launched recently")}>
            <Check className="w-5 h-5" aria-hidden="true" />
            <span className="sr-only">{t("app.dashboard.launched_tooltip", "Launched recently")}</span>
          </span>
        )}
      </span>
    )

  return (
    <div data-payload-tile={name} className="min-w-0 flex flex-col">
      <button
        type="button"
        onClick={onClick}
        aria-pressed={mode === 'favorites' ? Boolean(isFavorite) : undefined}
        disabled={isLoading || (mode === 'remove' && isUsb)}
        title={isUsb ? path : undefined}
        className={cn(
          'plate tile group flex-1 w-full min-w-0 flex text-left bg-bay border border-transparent rounded-tile disabled:cursor-default',
          tall ? 'flex-col justify-between p-4 min-h-[10rem]' : 'items-center px-4 py-1.5 min-h-[6rem]',
          mode && 'border-line', isLoading && 'is-on', mode === 'remove' && isUsb && 'opacity-50'
        )}
      >
        {showIcon && <PayloadIcon icon={icon} name={name} className={tall ? 'w-[4.5rem] h-[4.5rem] mb-3' : 'w-14 h-14 mr-4'} />}
        <span data-tile-text className={cn('block min-w-0', tall ? 'w-full' : 'flex-1')}>
          <PayloadName path={path} displayName={name} version={version} hideVersion hideIcon wrap
            className={cn('text-fg', large ? 'text-xl sm:text-2xl' : 'text-xl')} />
          <span className="flex items-center mt-0.5 h-7 text-base leading-snug">{detail}</span>
        </span>
      </button>
      {mode === 'favorites' && isFavorite && (
        <div className="grid grid-cols-2 gap-2 mt-2">
          <IconButton icon={ArrowLeft} label={t("app.dashboard.move_left", "Move left")} disabled={!canMoveLeft} onClick={() => onMove(-1)} className="w-full" />
          <IconButton icon={ArrowRight} label={t("app.dashboard.move_right", "Move right")} disabled={!canMoveRight} onClick={() => onMove(1)} className="w-full" />
        </div>
      )}
    </div>
  )
}

export default PayloadButton
