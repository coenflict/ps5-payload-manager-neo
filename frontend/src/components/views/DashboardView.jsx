import React from 'react'
import { Package, Star, Trash2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useRepository } from '../../contexts/RepositoryContext'
import { cn, isPS5, parsePayloadName } from '../../utils/helpers'
import { isOfficialSource } from '../../utils/payloadStatus'
import PayloadButton from '../ui/PayloadButton'

const DashboardView = ({
  items, loading: itemsLoading, config, favorites, onToggleFavorite, onMoveFavorite, launchHistory, launchingKey,
  onLaunch, onDelete, isFavoriteEditMode, setIsFavoriteEditMode, isManageMode, setIsManageMode, onOpenCatalog,
}) => {
  const { t } = useTranslation()
  const { getRepoEntry, findRepoEntryById } = useRepository()
  const itemMap = new Map()
  for (const d of items) {
    if (d && d.key) itemMap.set(d.key, d)
  }
  const activeFavoriteItems = favorites
    .map(k => itemMap.get(k))
    .filter(Boolean)
  const activeFavoriteKeys = new Set(activeFavoriteItems.map(d => d.key))
  const unfavorited = items.filter(d => !activeFavoriteKeys.has(d.key))

  // Extract translations to variables for i18next-parser compatibility
  const txtFavorites = t("app.dashboard.favorites", "Favorites")
  const txtOthers = t("app.dashboard.others", "Others")

  const gridCols = cn(
    "grid gap-4 md:gap-6 transition-all",
    isPS5 ? "grid-cols-3 xl:grid-cols-4" : "grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4"
  )
  const makeCard = (item) => {
    if (!item) return null
    const itemObj = (typeof item === 'string')
      ? (itemMap.get(item) || {
          key: item,
          slot: item,
          path: item,
          filename: item.split('/').pop(),
          name: item.split('/').pop(),
          kind: 'local',
          isUsb: item.startsWith('/mnt/usb'),
        })
      : item

    const isUsb = Boolean(itemObj.isUsb)
    let displayName = itemObj.name || itemObj.filename || ''
    let version = itemObj.version || null
    let author = null
    let icon = null
    let sourceName = null
    let repositoryName = null

    if (isUsb) {
      const parsed = parsePayloadName(itemObj.filename)
      displayName = parsed.displayName
      version = parsed.version
    } else if (itemObj.kind === 'local') {
      const parsed = parsePayloadName(itemObj.filename)
      displayName = parsed.displayName
      version = itemObj.version || parsed.version
      sourceName = t("app.dashboard.other_source_badge", "Other Source")
    } else {
      const repoMeta = getRepoEntry(itemObj.source_url, itemObj.id) || findRepoEntryById(itemObj.id)
      displayName = repoMeta?.name || itemObj.name || itemObj.id || itemObj.filename
      version = itemObj.version || repoMeta?.version || null
      author = repoMeta?.author || itemObj.author || null
      icon = repoMeta?.icon || null
      repositoryName = itemObj.source_name || repoMeta?.source_name || null
      const isOfficial = isOfficialSource(repositoryName, itemObj.source_url || repoMeta?.source_url)
      if (!isOfficial && (itemObj.hasDuplicateId || config.MULTI_SOURCES_ENABLED)) {
        sourceName = repositoryName
      }
    }

    const pathProp = itemObj.isUsb ? itemObj.path : (itemObj.path || itemObj.filename || itemObj.slot || '')
    const slotOrKey = itemObj.slot || itemObj.key || itemObj.path || ''
    const favIndex = favorites.indexOf(itemObj.key)
    const isFavorite = favIndex !== -1

    return (
      <PayloadButton
        key={itemObj.key || slotOrKey}
        path={pathProp}
        itemKey={itemObj.key}
        onClick={() => {
          if (isManageMode) {
            if (!isUsb) onDelete(itemObj.slot || slotOrKey, displayName)
            return
          }
          if (isFavoriteEditMode) onToggleFavorite(itemObj.key)
          else onLaunch(itemObj.isUsb ? itemObj.path : (itemObj.slot || slotOrKey), {
            name: displayName, path: pathProp, version, icon,
            sourceName,
          })
        }}
        onDelete={() => onDelete(itemObj.slot || slotOrKey, displayName)}
        isLoading={launchingKey !== null && launchingKey === (itemObj.isUsb ? itemObj.path : (itemObj.slot || slotOrKey))}
        sourceName={sourceName}
        version={version}
        icon={icon}
        showIcon={config.SHOW_DASHBOARD_ICONS !== false}
        author={author}
        displayName={displayName}
        isFavorite={isFavorite}
        isLaunched={launchHistory.includes(itemObj.key) || launchHistory.includes(itemObj.path)}
        isEditMode={isFavoriteEditMode}
        isManageMode={isManageMode}
        onMoveFavorite={(dir) => onMoveFavorite(itemObj.key, dir)}
        canMoveLeft={isFavorite && favIndex > 0}
        canMoveRight={isFavorite && favIndex < favorites.length - 1}
      />
    )
  }
  return (
    <div className={cn(
      "space-y-8 md:space-y-12 transition-all",
      isFavoriteEditMode ? "-m-4 md:-m-6 p-4 md:p-6 border-2 border-yellow-400/50 bg-yellow-400/5 rounded-ps-2xl" :
      isManageMode ? "-m-4 md:-m-6 p-4 md:p-6 border-2 border-red-500/50 bg-red-500/5 rounded-ps-2xl" : ""
    )}>
      <div className="flex items-center justify-between">
        <h2 className={cn(
          "text-4xl font-extrabold tracking-tight",
          isFavoriteEditMode ? "text-yellow-400" : isManageMode ? "text-red-500" : "text-white"
        )}>
          {isFavoriteEditMode ? (
            t("app.dashboard.editFavorites", "Edit Favorites")
          ) : isManageMode ? (
            t("app.dashboard.removePayload", "Remove Payload")
          ) : (
            <>{t("app.dashboard.title_1", "Launch")} <span className="text-ps-blue">{t("app.dashboard.title_2", "Payload")}</span></>
          )}
        </h2>
        <div className="flex items-center space-x-3">
          <button
            onClick={() => { setIsManageMode(!isManageMode); setIsFavoriteEditMode(false); }}
            className={cn(
              "p-3 rounded-full transition-colors flex items-center justify-center",
              isManageMode ? "bg-red-600/20 text-red-500" : "bg-white/5 text-zinc-400 hover:text-white hover:bg-white/10"
            )}
            title={t("app.dashboard.removePayload", "Remove Payload")}
          >
            <Trash2 className={cn("w-6 h-6", isManageMode && "text-red-500")} />
          </button>
          <button
            onClick={() => { setIsFavoriteEditMode(!isFavoriteEditMode); setIsManageMode(false); }}
            className={cn(
              "p-3 rounded-full transition-colors flex items-center justify-center",
              isFavoriteEditMode ? "bg-yellow-400/20 text-yellow-400" : "bg-white/5 text-zinc-400 hover:text-white hover:bg-white/10"
            )}
            title={t("app.dashboard.editFavorites", "Edit Favorites")}
          >
            <Star className={cn("w-6 h-6", isFavoriteEditMode && "fill-yellow-400")} />
          </button>
        </div>
      </div>
      {itemsLoading ? (
        <div className={gridCols}>
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="glass-card p-6 rounded-ps-xl flex flex-col space-y-2 border-white/5">
              <div className="h-7 w-40 bg-white/5 rounded-lg" />
              <div className="h-3 w-20 bg-white/5 rounded-md opacity-50" />
            </div>
          ))}
        </div>
      ) : items.length === 0 ? (
        <div className={gridCols}>
          <div className="col-span-full py-20 border-2 border-dashed border-white/5 rounded-ps-xl flex flex-col items-center justify-center space-y-6 bg-white/[0.01]">
            <Package className="w-16 h-16 text-white/10" />
            <div className="text-center">
              <p className="text-white font-extrabold tracking-tight text-2xl">{t("app.dashboard.empty.title", "Empty Library")}</p>
              <p className="text-zinc-500 font-medium">{t("app.dashboard.empty.message", "Add payloads from the Cloud Hub to get started.")}</p>
            </div>
            <button onClick={() => { onOpenCatalog() }} className="px-8 py-3 bg-ps-blue text-white rounded-xl font-bold tracking-tight">{t("app.dashboard.empty.button", "Open Repository")}</button>
          </div>
        </div>
      ) : (
        <div className="space-y-8 md:space-y-12">
          {activeFavoriteItems.length > 0 && (
            <div className="space-y-4">
              <div className="flex items-center gap-3">
                <Star className="w-5 h-5 text-yellow-400 fill-yellow-400" />
                <span className="text-sm font-bold tracking-widest uppercase text-yellow-400">{txtFavorites}</span>
              </div>
              <div className={gridCols}>
                {activeFavoriteItems.map(makeCard)}
              </div>
              <div className="border-t border-white/5 pt-8">
                <p className="text-sm font-bold tracking-widest uppercase text-zinc-500 mb-4">{txtOthers}</p>
                <div className={gridCols}>
                  {unfavorited.map(makeCard)}
                </div>
              </div>
            </div>
          )}
          {activeFavoriteItems.length === 0 && (
            <div className={gridCols}>
              {items.map(makeCard)}
            </div>
          )}
        </div>
      )}
    </div>
  )
}

export default DashboardView
