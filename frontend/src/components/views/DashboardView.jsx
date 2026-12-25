import React from 'react'
import { Package, Star, Trash2 } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { useRepository } from '../../contexts/RepositoryContext'
import { cn } from '../../utils/helpers'
import { payloadMeta } from '../../utils/payloadMeta'
import Button from '../ui/Button'
import NextStart from '../ui/NextStart'
import PayloadButton from '../ui/PayloadButton'
import { EmptyState, PageHeader } from '../ui/Page'

const GRID = 'grid gap-3 md:gap-4 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4'

// A phone only has room for the icons beside the title.
const HeaderAction = ({ icon, label, onClick }) => (
  <Button icon={icon} title={label} aria-label={label} onClick={onClick} className="w-12 px-0 md:w-auto md:px-5" labelClassName="hidden md:block">{label}</Button>
)

const DashboardView = ({
  items, loading, config, favorites, onToggleFavorite, onMoveFavorite, launchHistory, launchingKey,
  onLaunch, onDelete, isFavoriteEditMode, setIsFavoriteEditMode, isManageMode, setIsManageMode, onNavigate, onOpenCatalog,
}) => {
  const { t } = useTranslation()
  const repository = useRepository()
  const mode = isFavoriteEditMode ? 'favorites' : isManageMode ? 'remove' : null
  const byKey = new Map(items.filter(item => item?.key).map(item => [item.key, item]))
  const favoriteItems = favorites.map(key => byKey.get(key)).filter(Boolean)
  const favoriteKeys = new Set(favoriteItems.map(item => item.key))
  const others = items.filter(item => !favoriteKeys.has(item.key))

  const leaveMode = () => { setIsFavoriteEditMode(false); setIsManageMode(false) }

  const makeTile = item => {
    const { name, version, icon, sourceName, foreign } = payloadMeta(item, repository, config.MULTI_SOURCES_ENABLED)
    const source = foreign ? t("app.dashboard.other_source_badge", "Other source") : sourceName
    const target = item.isUsb ? item.path : item.slot
    const favoriteIndex = favorites.indexOf(item.key)
    const choose = () => {
      if (mode === 'remove') { if (!item.isUsb) onDelete(item.slot, name) }
      else if (mode === 'favorites') onToggleFavorite(item.key)
      else onLaunch(target, { name, path: item.path || item.filename, version, icon, sourceName: source })
    }
    return (
      <PayloadButton
        key={item.key}
        path={item.path || item.filename}
        name={name} version={version} icon={icon} sourceName={source} isUsb={item.isUsb}
        showIcon={config.SHOW_DASHBOARD_ICONS !== false}
        large={favoriteIndex !== -1}
        mode={mode}
        isFavorite={favoriteIndex !== -1}
        isLaunched={launchHistory.includes(item.key) || launchHistory.includes(item.path)}
        isLoading={launchingKey !== null && launchingKey === target}
        onClick={choose}
        onMove={direction => onMoveFavorite(item.key, direction)}
        canMoveLeft={favoriteIndex > 0}
        canMoveRight={favoriteIndex !== -1 && favoriteIndex < favorites.length - 1}
      />
    )
  }

  const title = { favorites: t("app.dashboard.editFavorites", "Edit favorites"), remove: t("app.dashboard.remove_mode", "Remove payloads") }[mode]
    || t("app.dashboard.title", "Launch a payload")
  const actions = mode ? <Button look="primary" onClick={leaveMode}>{t("app.dashboard.done", "Done")}</Button> : items.length > 0 && (
    <>
      <HeaderAction icon={Star} label={t("app.dashboard.editFavorites", "Edit favorites")} onClick={() => setIsFavoriteEditMode(true)} />
      <HeaderAction icon={Trash2} label={t("app.dashboard.remove_mode", "Remove payloads")} onClick={() => setIsManageMode(true)} />
    </>
  )

  return (
    <div data-dashboard-mode={mode || 'launch'}>
      <PageHeader title={title} actions={actions}>
        {mode === 'favorites' && t("app.dashboard.edit_hint", "Choose a payload to add or remove it. Favorites come first and are larger.")}
        {mode === 'remove' && t("app.dashboard.remove_hint", "Choose the payload to remove. Nothing is deleted until you confirm it.")}
      </PageHeader>

      {items.length === 0 ? (loading ? (
        <div className={GRID} role="status" aria-label={t("autoload_overlay.loading", "Loading payloads...")}>
          {Array.from({ length: 8 }).map((_, i) => (
            <div key={i} className="panel min-h-[6rem] px-4 flex items-center">
              <span className="w-14 h-14 rounded-control bg-fill shrink-0" />
              <span className="ml-4 h-5 w-2/5 rounded-md bg-fill" />
            </div>
          ))}
        </div>
      ) : (
        <EmptyState icon={Package} title={t("app.dashboard.empty.title", "No payloads yet")}
          action={<Button look="primary" onClick={onOpenCatalog}>{t("app.dashboard.empty.button", "Get payloads")}</Button>}>
          {t("app.dashboard.empty.message", "Install one from a repository or upload your own file.")}
        </EmptyState>
      )) : (
        <>
          {favoriteItems.length > 0 && (
            <section className="mb-3 md:mb-4">
              <h3 className="sr-only">{t("app.dashboard.favorites", "Favorites")}</h3>
              <div className={cn(GRID, 'grid-cols-2')}>{favoriteItems.map(makeTile)}</div>
            </section>
          )}
          {others.length > 0 && (
            <section>
              <h3 className="sr-only">{favoriteItems.length ? t("app.dashboard.others", "Others") : t("app.dashboard.all", "All payloads")}</h3>
              <div className={GRID}>{others.map(makeTile)}</div>
            </section>
          )}
        </>
      )}
      {!mode && (loading || items.length > 0) && <NextStart items={items} itemsLoading={loading} config={config} onNavigate={onNavigate} />}
    </div>
  )
}

export default DashboardView
