import React from 'react'
import { useTranslation } from 'react-i18next'
import PayloadName from './PayloadName'
import PayloadIcon from './PayloadIcon'
import Status from './Status'
import { firmwareMismatch } from '../../utils/catalog'

// One row of the catalog: what it is, whether you have it, and what speaks against it.
const PayloadCard = ({ payload, onClick, statusInfo, isUpdate: isUpdateProp, isInstalled: isInstalledProp, firmware, sourceName }) => {
  const { t } = useTranslation()
  const isUpdate = statusInfo ? statusInfo.isUpdate : Boolean(isUpdateProp)
  const isInstalled = statusInfo ? statusInfo.isInstalled : Boolean(isInstalledProp)
  const alsoInstalledFrom = !isInstalled && !isUpdate && statusInfo?.alsoInstalledFrom
  const mismatch = firmwareMismatch(payload, firmware, t)
  // What you have, unless an update makes the catalog's version the interesting one.
  const version = (isInstalled && statusInfo?.installedSlot?.version) || payload.version
  const note = mismatch || (alsoInstalledFrom && t('storage_hub.also_installed_hint', 'Also installed from {{source}}', { source: alsoInstalledFrom }))

  return (
    <button type="button" onClick={onClick} data-payload={payload.id || payload.filename}
      className="plate tile group w-full min-w-0 h-full flex items-center p-3 pr-4 text-left bg-bay border border-transparent rounded-tile">
      <PayloadIcon icon={payload.icon} name={payload.filename} className="w-12 h-12 sm:w-14 sm:h-14 rounded-control" />
      <span className="block ml-3 sm:ml-4 flex-1 min-w-0">
        <PayloadName path={payload.filename} hideVersion hideIcon displayName={payload.name} className="font-display text-xl text-fg" />
        <span className="text-base leading-snug text-dim line-clamp-2 sm:line-clamp-1">
          {payload.description || t('storage_hub.no_description', 'No description available')}
        </span>
        {note && <span className="block text-base leading-snug text-held">{note}</span>}
      </span>
      <span className="ml-3 sm:ml-4 shrink-0 flex flex-col items-end text-right">
        {isUpdate ? <Status tone="held">{t('storage_hub.update_badge', 'Update')}</Status>
          : isInstalled && <Status tone="ok">{t('storage_hub.installed_badge', 'Installed')}</Status>}
        {version && <span className="max-w-[6rem] sm:max-w-[10rem] truncate text-base text-dim">{version}</span>}
        {sourceName && <span className="hidden sm:block max-w-[10rem] truncate text-sm text-faint">{sourceName}</span>}
      </span>
    </button>
  )
}

export default PayloadCard
