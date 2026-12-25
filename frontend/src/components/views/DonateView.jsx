import React from 'react'
import { ExternalLink } from 'lucide-react'
import { QRCodeSVG } from 'qrcode.react'
import { useTranslation } from 'react-i18next'
import { isPS5 } from '../../utils/helpers'
import { PageHeader } from '../ui/Page'

const DonateView = () => {
  const { t } = useTranslation()
  const donateUrl = 'https://github.com/itsPLK/ps5-payload-manager/blob/main/DONATE.md';
  return (
    <div>
      <PageHeader title={t('donate.title', 'Support PLK')}>
        {t('donate.text', 'Neo is built on PS5 Payload Manager, which PLK made and gives away for free. Donations go to PLK, not to Neo.')}
      </PageHeader>
      {isPS5 ? (
        <div className="panel p-8 inline-flex items-center max-w-full">
          <div className="bg-white p-5 rounded-control shrink-0"><QRCodeSVG value={donateUrl} size={280} level="H" /></div>
          <div className="ml-8 min-w-0">
            <p className="font-display font-bold text-2xl leading-tight text-fg">{t('donate.scan', 'Scan the code with your phone')}</p>
            <p className="mt-2 text-lg leading-snug text-dim max-w-[36ch]">{t('donate.scan_text', 'It opens the page with every way to donate, on GitHub.')}</p>
          </div>
        </div>
      ) : (
        <a href={donateUrl} target="_blank" rel="noopener noreferrer"
          className="plate inline-flex items-center justify-center min-h-[3rem] px-5 border border-signal bg-signal text-white rounded-control font-display font-bold text-lg">
          {t('donate.view_options_btn', 'See the ways to donate')}
          <ExternalLink className="w-5 h-5 ml-2.5 shrink-0" />
        </a>
      )}
    </div>
  )
}

export default DonateView
