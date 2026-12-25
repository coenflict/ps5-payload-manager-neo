import React, { useState, useEffect, useRef } from 'react';
import { ArrowLeft, ArrowUpCircle, CloudDownload, ExternalLink, Loader2, Play, Trash2 } from 'lucide-react';
import { parseMarkdown } from '../../utils/markdown';
import { cn } from '../../utils/helpers';
import { isGitHubUrl } from '../../utils/payloadStatus';
import { useTranslation } from 'react-i18next';
import PayloadIcon from './PayloadIcon';
import Modal from './Modal';
import ReleaseDetails from './ReleaseDetails';
import Button, { IconButton } from './Button';
import Status, { Chip } from './Status';
import { firmwareMismatch } from '../../utils/catalog';
import { formatFirmwareRange } from '../../utils/firmware';

const Fact = ({ label, children }) => (
  <div className="py-3 border-t border-line first:border-t-0 first:pt-0">
    <dt className="text-sm text-faint">{label}</dt>
    <dd className="text-lg leading-snug text-fg break-words">{children}</dd>
  </div>
);

const getRepoUrl = (p) => {
  if (!p) return null;
  if (p.repository) return p.repository;
  if (p.repo_url) return p.repo_url;
  if (p.source) {
    return p.source.replace(/\/releases(\/.*)?$/, '');
  }
  if (p.source_direct) {
    return p.source_direct.replace(/\/releases(\/.*)?$/, '');
  }
  return null;
};

const getReadmeUrls = (payload, srcUrl) => {
  const urls = [];

  // 1. Explicit details_url
  if (payload?.details_url) {
    let url = payload.details_url;
    if (typeof url === 'string' && !url.startsWith('http') && srcUrl) {
      const base = srcUrl.substring(0, srcUrl.lastIndexOf('/') + 1);
      url = base + url;
    }
    urls.push(url);
  }

  // 2. GitHub repo README fallback
  const repo = getRepoUrl(payload);
  if (repo) {
    const match = repo.match(/^https?:\/\/(?:www\.)?github\.com\/([^/]+)\/([^/]+)/i);
    if (match) {
      const owner = match[1];
      const repoName = match[2].replace(/\.git$/, '');
      urls.push(`https://raw.githubusercontent.com/${owner}/${repoName}/HEAD/README.md`);
      urls.push(`https://raw.githubusercontent.com/${owner}/${repoName}/main/README.md`);
      urls.push(`https://raw.githubusercontent.com/${owner}/${repoName}/master/README.md`);
    }
  }

  return urls;
};

const PayloadDetailPanel = ({
  payload,
  onClose,
  onInstall,
  onDelete,
  onLaunch,
  statusInfo,
  isInstalled,
  isUpdate,
  isInstalling = false,
  srcUrl,
  srcId,
  firmware = '',
  externalLinkUrl: propExternalLinkUrl,
  setExternalLinkUrl: propSetExternalLinkUrl,
}) => {
  const { t } = useTranslation();
  const [detailsHtml, setDetailsHtml] = useState(null);
  const [loading, setLoading] = useState(false);
  const [localLinkUrl, setLocalLinkUrl] = useState(null);
  const detailsRef = useRef(null);

  const linkModalUrl = propExternalLinkUrl !== undefined ? propExternalLinkUrl : localLinkUrl;
  const setLinkModalUrl = propSetExternalLinkUrl || setLocalLinkUrl;

  const repoUrl = getRepoUrl(payload);
  const installedSlot = statusInfo?.installedSlot?.slot;
  const canRemove = Boolean(isInstalled && installedSlot && onDelete);

  const handleMarkdownClick = (e) => {
    const link = e.target.closest('a');
    if (!link) return;
    const href = link.getAttribute('href');
    if (!href) return;
    if (href.startsWith('#')) return;

    e.preventDefault();
    e.stopPropagation();
    setLinkModalUrl(href);
  };

  useEffect(() => {
    const urls = getReadmeUrls(payload, srcUrl);
    if (urls.length === 0) {
      return;
    }

    let cancelled = false;
    const fetchDetails = async () => {
      setDetailsHtml(null);
      setLoading(true);
      let foundText = null;

      for (const url of urls) {
        try {
          const res = await fetch(url);
          if (res.ok) {
            const text = await res.text();
            if (text && !text.trim().startsWith('<!DOCTYPE') && !text.trim().startsWith('<html')) {
              foundText = text;
              break;
            }
          }
        } catch {
          /* try next candidate */
        }
      }

      if (cancelled) return;

      if (foundText) setDetailsHtml(parseMarkdown(foundText));
      setLoading(false);
    };

    fetchDetails();
    return () => {
      cancelled = true;
    };
  }, [payload, srcUrl]);

  if (!payload) return null;

  const buttonAction = statusInfo ? statusInfo.buttonAction : (isUpdate ? 'update' : (isInstalled ? 'reinstall' : 'install'));
  const mismatch = firmwareMismatch(payload, firmware, t);
  const range = formatFirmwareRange(payload.fw_min, payload.fw_max, t);
  const installedVersion = statusInfo?.installedSlot?.version;
  const repoLabel = repoUrl && repoUrl.replace(isGitHubUrl(repoUrl) ? /^https?:\/\/(?:www\.)?github\.com\//i : /^https?:\/\/(?:www\.)?/i, '').replace(/\/$/, '');
  const openRepo = (e) => {
    e.preventDefault();
    setLinkModalUrl(repoUrl);
  };

  const action = isInstalling ? (
    <Button look="primary" busy className="w-full">
      {buttonAction === 'update' || isUpdate ? t("payload_detail.updating", "Updating...") : t("payload_detail.installing", "Installing...")}
    </Button>
  ) : buttonAction === 'update' || buttonAction === 'install' ? (
    <Button look={mismatch ? 'secondary' : 'primary'} icon={buttonAction === 'update' ? ArrowUpCircle : CloudDownload} className="w-full"
      onClick={() => onInstall(payload, srcId, srcUrl, statusInfo)}>
      {mismatch ? t("payload_detail.install_anyway", "Install anyway")
        : buttonAction === 'update' ? t("payload_detail.update", "Update") : t("payload_detail.install", "Install")}
    </Button>
  ) : null;

  return (
    <div className="w-full min-w-0 max-w-full pb-10">
      <header className="flex items-start mb-8">
        <IconButton icon={ArrowLeft} label={t("storage_hub.back_to_repository", "Back to the catalog")} onClick={onClose} className="mr-4" />
        <PayloadIcon icon={payload.icon} name={payload.filename} className="hidden sm:flex w-24 h-24 mr-6" />
        <div className="min-w-0 flex-1">
          <h1 className="text-4xl md:text-5xl leading-none text-fg pt-1 break-words">{payload.name || payload.filename}</h1>
          <div className="flex flex-wrap items-center -mx-1.5 mt-2">
            {(installedVersion || payload.version) && <Chip className="m-1.5">{installedVersion || payload.version}</Chip>}
            {payload.category && <Chip className="m-1.5">{t(`category.${payload.category}`, payload.category)}</Chip>}
            {isInstalled && <Status tone="ok" className="m-1.5">{t("payload_detail.installed", "Installed")}</Status>}
            {isUpdate && !isInstalled && <Status tone="held" className="m-1.5">{t("storage_hub.update_badge", "Update")}</Status>}
          </div>
          {payload.description && <p className="mt-2 text-lg md:text-xl leading-snug text-dim max-w-[65ch]">{payload.description}</p>}
        </div>
      </header>

      <div className="lg:flex lg:items-start">
        {/* What you can do with it, and the facts that decide it */}
        <aside className="panel p-5 md:p-6 mb-8 lg:mb-0 lg:order-2 lg:ml-8 lg:w-[22rem] shrink-0 min-w-0">
          {mismatch && <Status tone="held" className="mb-4 leading-snug">{mismatch}</Status>}
          {statusInfo?.restartRequired && (
            <p className="mb-4 text-base text-fg">{t("app.toasts.self_update_downloaded", "Update downloaded. It is applied at the next start.")}</p>
          )}
          {statusInfo?.alsoInstalledFrom && (
            <p className="mb-4 text-base text-held">{t("storage_hub.also_installed_hint", "Also installed from {{source}}", { source: statusInfo.alsoInstalledFrom })}</p>
          )}
          {action}
          {installedSlot && onLaunch && (
            <Button look={action ? 'secondary' : 'primary'} icon={Play} disabled={isInstalling} className={cn('w-full', action && 'mt-3')} onClick={() => onLaunch(installedSlot)}>
              {t("payload_detail.launch", "Launch")}
            </Button>
          )}
          <dl className={cn((action || installedSlot) && 'mt-6')}>
            {installedVersion && payload.version && installedVersion !== payload.version && <Fact label={t("payload_detail.catalog_version", "Version in the catalog")}>{payload.version}</Fact>}
            <Fact label={t("app.nav.firmware", "Firmware")}>
              {range || t("payload_detail.firmware_unknown", "Not stated")}
              {payload.fw === 'ok' && firmware && <span className="block text-base text-dim">{t("payload_detail.firmware_ok", "Includes this console ({{firmware}})", { firmware })}</span>}
            </Fact>
            {payload.author && <Fact label={t("payload_detail.author", "Made by")}>{payload.author}</Fact>}
            {repoUrl && (
              <Fact label={t("payload_detail.project", "Project page")}>
                <a href={repoUrl} target="_blank" rel="noopener noreferrer" onClick={openRepo} title={repoUrl}
                  className="inline-flex items-center max-w-full min-h-[2.5rem] text-light underline underline-offset-4">
                  <span className="min-w-0 break-words">{repoLabel}</span>
                  <ExternalLink className="w-5 h-5 ml-2 shrink-0" />
                </a>
              </Fact>
            )}
            {payload.filename && <Fact label={t("payload_detail.file", "File")}><span className="text-base break-all">{payload.filename}</span></Fact>}
          </dl>
          {canRemove && (
            <Button look="danger" icon={Trash2} disabled={isInstalling} className="w-full mt-5"
              onClick={() => onDelete(installedSlot, payload.name || payload.filename)}>
              {t("app.dashboard.removePayload", "Remove payload")}
            </Button>
          )}
        </aside>

        <div className="min-w-0 flex-1">
          <ReleaseDetails
            key={JSON.stringify([srcUrl, payload.id, payload.filename, payload.version, payload.source_direct, payload.url, payload.source, payload.repository, payload.repo_url])}
            payload={payload} onMarkdownClick={handleMarkdownClick}
          />

          <section className="panel px-5 py-6 md:px-6 min-w-0 max-w-full overflow-hidden">
            <h3 className="text-2xl leading-tight text-fg mb-5">{t("payload_detail.readme_title", "README")}</h3>
            {loading ? (
              <p className="flex items-center text-base text-dim" role="status">
                <Loader2 className="w-5 h-5 mr-3 animate-spin" />
                {t("payload_detail.loading_details", "Loading README...")}
              </p>
            ) : detailsHtml ? (
              <div
                ref={detailsRef}
                className="markdown-body min-w-0 !max-w-[75ch]"
                onClick={handleMarkdownClick}
                dangerouslySetInnerHTML={{ __html: detailsHtml }}
              />
            ) : (
              <p className="text-base text-dim">{t("payload_detail.no_readme", "No README available for this payload.")}</p>
            )}
          </section>
        </div>
      </div>

      {/* External Link Confirmation Modal */}
      <Modal
        show={Boolean(linkModalUrl)}
        title={t("payload_detail.external_link_title", "Open external link")}
        onClose={() => setLinkModalUrl(null)}
        footer={
          <>
            <Button onClick={() => setLinkModalUrl(null)}>{t("app.buttons.cancel", "Cancel")}</Button>
            <a
              href={linkModalUrl || '#'}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => {
                setTimeout(() => {
                  setLinkModalUrl(null);
                }, 100);
              }}
              className="plate inline-flex items-center justify-center min-h-[3rem] px-5 border rounded-control font-display font-bold text-lg bg-signal border-signal text-white"
            >
              {t("payload_detail.open_link", "Open link")}
            </a>
          </>
        }
      >
        <p>{t("payload_detail.external_link_confirm", "Are you sure you want to open this external link?")}</p>
        <p className="mt-4 p-3 rounded-control bg-fill text-base text-fg break-all select-all">{linkModalUrl}</p>
      </Modal>
    </div>
  );
};

export default PayloadDetailPanel;
