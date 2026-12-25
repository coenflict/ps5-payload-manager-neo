import { useEffect, useState } from 'react';
import { ChevronDown, Loader2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { fetchReleaseNotes } from '../../utils/releaseNotes';
import { createRequestScope } from '../../utils/requestScope';
import { parseMarkdown } from '../../utils/markdown';

export default function ReleaseDetails({ payload, onMarkdownClick }) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  const [notes, setNotes] = useState(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (!expanded || notes !== null) return;
    const scope = createRequestScope();
    const load = async () => {
      setLoading(true);
      try {
        const markdown = await fetchReleaseNotes(payload, { signal: scope.signal });
        if (!scope.aborted) setNotes(markdown);
      } catch {
        // Leave notes unresolved so reopening can retry a failed request.
      } finally {
        if (!scope.aborted) setLoading(false);
      }
    };
    load();
    return () => scope.abort();
  }, [expanded, notes, payload]);

  return (
    <details className="group panel mb-10 min-w-0 max-w-full overflow-hidden"
      onToggle={event => setExpanded(event.currentTarget.open)}>
      <summary className="release-details-summary plate flex items-center px-5 md:px-6 min-h-[4rem] list-none cursor-pointer rounded-tile font-display font-bold text-2xl text-fg">
        <span className="flex-1 min-w-0">{t('payload_detail.release_details', 'Release details')}</span>
        <ChevronDown className="w-6 h-6 ml-3 shrink-0 group-open:rotate-180" />
      </summary>
      {expanded && <div className="px-5 pb-6 pt-4 md:px-6">
        {loading ? <div className="flex items-center text-base text-dim" role="status">
          <Loader2 className="w-5 h-5 mr-3 animate-spin" />
          {t('payload_detail.loading_release', 'Loading release details...')}
        </div> : notes ? <div className="markdown-body min-w-0 max-w-[75ch]"
          onClick={onMarkdownClick} dangerouslySetInnerHTML={{ __html: parseMarkdown(notes) }} />
          : <p className="text-base text-dim">{t('payload_detail.no_release_notes', 'No release notes available for this version.')}</p>}
      </div>}
    </details>
  );
}
