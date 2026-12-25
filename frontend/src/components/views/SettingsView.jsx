import React, { useState } from 'react'
import { useTranslation } from 'react-i18next'
import { useUpdates } from '../../contexts/UpdatesContext'
import { isPS5 } from '../../utils/helpers'
import { LANGUAGE_NAMES } from '../../utils/localeSupport'
import Button from '../ui/Button'
import Choice from '../ui/Choice'
import LinkRow from '../ui/LinkRow'
import { PageHeader, Section, SettingRow } from '../ui/Page'
import Toggle from '../ui/Toggle'

const FOLLOW_BROWSER_LANGUAGE = '__auto__'

const isFollowingBrowserLanguage = () => {
  try {
    return !localStorage.getItem('i18nextLng')
  } catch {
    return true
  }
}

const SettingsView = ({ config, onSaveConfig, setShowLogs, onNavigate, onClearCache }) => {
  const { t, i18n } = useTranslation()
  const { status, firmware } = useUpdates()
  const [followBrowserLanguage, setFollowBrowserLanguage] = useState(isFollowingBrowserLanguage)

  const [clearingCache, setClearingCache] = useState(false)
  const [cacheMessage, setCacheMessage] = useState('')
  const handleClearCache = async () => {
    if (clearingCache) return
    setClearingCache(true)
    setCacheMessage('')
    try {
      await onClearCache()
      setCacheMessage(t('settings.cache_cleared', 'Catalog cache cleared.'))
    } catch {
      setCacheMessage(t('settings.cache_failed', 'Could not clear the catalog cache.'))
    } finally { setClearingCache(false) }
  }

  const getLanguageDisplayName = lang => LANGUAGE_NAMES[lang] || lang
  const currentLang = i18n.resolvedLanguage || i18n.language || 'en'
  const selectedLanguage = followBrowserLanguage ? FOLLOW_BROWSER_LANGUAGE : currentLang

  const handleLanguageChange = async (event) => {
    const language = event.target.value
    const followBrowser = language === FOLLOW_BROWSER_LANGUAGE
    setFollowBrowserLanguage(followBrowser)
    try {
      if (followBrowser) localStorage.removeItem('i18nextLng')
      else localStorage.setItem('i18nextLng', language)
    } catch {
      // Continue with an in-memory language change if storage is unavailable.
    }
    await i18n.changeLanguage(followBrowser ? undefined : language)
  }

  // `initial`: what the backend does while the config file has no value yet.
  const setting = (key, initial, title, description) => {
    const value = initial ? config[key] !== false : config[key] === true
    return <SettingRow title={title} description={description}
      control={<Toggle label={title} value={value} onChange={next => onSaveConfig({ [key]: next })} />} />
  }

  return (
    <div>
      <PageHeader title={t('settings.title', 'Settings')} />

      {/* The phone's bottom bar has no room for these; everywhere else they are in the side rail. */}
      {!isPS5 && (
        <Section className="md:hidden">
          <div className="panel">
            <LinkRow title={t('app.nav.processes', 'Active Processes')} description={t('settings.processes_desc', 'See what runs on the console and stop it.')} onClick={() => onNavigate('processes')} />
            <LinkRow title={t('app.nav.donate', 'Donate')} description={t('settings.donate_desc', 'Support the maker of PS5 Payload Manager.')} onClick={() => onNavigate('donate')} />
          </div>
        </Section>
      )}

      <div className="2xl:grid 2xl:grid-cols-2 2xl:gap-x-10 2xl:items-start">
        <div className="min-w-0">
          <Section title={t('settings.group_startup', 'Startup and autoload')}>
            <div className="panel">
              <SettingRow title={t('settings.autoload_delay_title', 'Wait before autoload')}
                description={t('settings.autoload_delay_desc', 'Time you have to cancel before the first payload starts.')}>
                <Choice label={t('settings.autoload_delay_title', 'Wait before autoload')} value={config.AUTOLOAD_DELAY ?? 5}
                  onChange={value => onSaveConfig({ AUTOLOAD_DELAY: value })}
                  options={[3, 5, 10].map(value => ({ value, label: t('settings.seconds', '{{seconds}} seconds', { seconds: value }) }))} />
              </SettingRow>
              {setting('AUTOLOAD_RETURN_TO_DASHBOARD', false, t('settings.autoload_return_title', 'Show the dashboard after autoload'),
                t('settings.autoload_return_desc', 'Three seconds after all payloads have loaded successfully.'))}
              {setting('AUTOLOAD_RETURN_HOME', false, t('settings.autoload_home_title', 'Go to the PS5 home screen after autoload'),
                t('settings.autoload_home_desc', 'Closes the browser three seconds after all payloads have loaded successfully. Only works when Payload Manager opened the browser itself.'))}
              {setting('AUTO_BROWSER_OPEN', true, t('settings.auto_open_title', 'Open the browser at startup'),
                t('settings.auto_open_desc', 'Shows this page on the console as soon as Payload Manager runs.'))}
              {setting('KILL_DISC_PLAYER_ON_STARTUP', true, t('settings.kill_disc_title', 'Close Disc Player at startup'),
                t('settings.kill_disc_desc', 'For consoles that are jailbroken with a Blu-ray disc (BD-JB).'))}
            </div>
          </Section>

          <Section title={t('settings.group_app', 'App and language')}>
            <div className="panel">
              <SettingRow title={t('settings.language_title', 'Language')} description={t('settings.language_disclaimer', 'Translations are made by the community and may contain mistakes.')}>
                <select value={selectedLanguage} onChange={handleLanguageChange} aria-label={t('settings.language_title', 'Language')} className="field w-full text-lg">
                  <option value={FOLLOW_BROWSER_LANGUAGE}>{t('settings.language_system_default', 'Same as the system')}</option>
                  {Object.keys(i18n.store.data).map(lang => <option key={lang} value={lang}>{getLanguageDisplayName(lang)}</option>)}
                </select>
              </SettingRow>
              {setting('SHOW_DASHBOARD_ICONS', true, t('settings.dashboard_icons_title', 'Show icons on the dashboard'),
                t('settings.dashboard_icons_desc', 'Without icons there is more room for the names.'))}
              {setting('AUTO_INSTALL_APP', true, t('settings.auto_install_title', 'Put the app on the home screen'),
                t('settings.auto_install_desc', 'Installs the Payload Manager app on the PS5 home screen when it is missing.'))}
            </div>
          </Section>
        </div>

        <div className="min-w-0">
          <Section title={t('settings.group_sources', 'Payloads and sources')}>
            <div className="panel">
              <LinkRow title={t('settings.updates_title', 'Payload updates')} onClick={() => onNavigate('updates')}
                description={t('settings.updates_desc', 'Choose per payload how it updates, and which repository it follows.')} />
              {setting('MULTI_SOURCES_ENABLED', false, t('settings.multi_sources_title', 'Use more than one catalog'),
                t('settings.multi_sources_desc', 'Adds catalogs made by others next to the official one.'))}
              {config.MULTI_SOURCES_ENABLED === true && (
                <LinkRow title={t('settings.manage_sources_title', 'Manage catalogs')} onClick={() => onNavigate('sources')}
                  description={t('settings.manage_sources_desc', 'Add or remove catalogs, or change their order.')} />
              )}
              <SettingRow title={t('settings.scan_usb_title', 'Look for payloads on USB drives')}
                description={t('settings.scan_usb_desc', 'Finds .elf and .bin files that are not inside a folder.')}
                control={<Toggle label={t('settings.scan_usb_title', 'Look for payloads on USB drives')} value={config.SCAN_USB_PAYLOADS}
                  onChange={value => onSaveConfig({ SCAN_USB_PAYLOADS: value })} />} />
              {setting('PAYLOAD_API_ENABLED', true, t('settings.payload_api_title', 'Let payloads update themselves'),
                t('settings.payload_api_desc', 'Payloads can look for their own updates, install them and start other installed payloads (Payload API). Anyone on your network can use this too.'))}
            </div>
          </Section>

          <Section title={t('settings.group_maintenance', 'Maintenance')}>
            <div className="panel">
              <SettingRow title={t('settings.cache_title', 'Clear the catalog cache')}
                description={t('settings.cache_desc', 'Downloads the catalogs and icons again. Your payloads and settings stay.')}
                control={<Button busy={clearingCache} onClick={handleClearCache}>
                  {clearingCache ? t('settings.cache_clearing', 'Clearing…') : t('settings.cache_clear', 'Clear cache')}
                </Button>}>
                {cacheMessage && <p role="status" className="text-base text-fg">{cacheMessage}</p>}
              </SettingRow>
              <LinkRow title={t('settings.log_viewer_title', 'Open the log')} onClick={() => setShowLogs(true)}
                description={t('settings.log_viewer_desc', 'Shows live what Payload Manager is doing. Useful when something does not work.')} />
            </div>
          </Section>

          <Section title={t('settings.group_about', 'About')}>
            <div className="panel px-5 md:px-6 py-5">
              <p className="text-base leading-snug text-dim max-w-[65ch]">
                {t('settings.about_text', 'Payload Manager Neo is a fork of PS5 Payload Manager by PLK, with automatic updates that keep an eye on your firmware.')}
              </p>
              <dl className="mt-4 grid grid-cols-[auto_minmax(0,1fr)] gap-x-6 gap-y-2 text-base">
                {[
                  [t('app.nav.version', 'Version'), status?.channel?.running],
                  [t('app.nav.firmware', 'Firmware'), firmware],
                  [t('updates.channel', 'Releases from'), status?.channel?.repo],
                ].filter(row => row[1]).map(([label, value]) => (
                  <React.Fragment key={label}><dt className="text-faint">{label}</dt><dd className="text-fg font-semibold break-words">{value}</dd></React.Fragment>
                ))}
              </dl>
            </div>
          </Section>
        </div>
      </div>
    </div>
  )
}

export default SettingsView
