import { Fragment } from 'react';
import { matchRanges, parseQuery } from '../../../shared/search';
import type { SearchHit, SearchResults, SearchSource } from '../../../shared/types';

export const SOURCE_LABEL: Record<SearchSource, string> = {
  device: 'MobiScribe',
  app: 'This app',
  title: 'Title',
  memo: 'Memo',
};

/** Render an FTS snippet (matches wrapped in \u0001…\u0002) with <mark>. */
export function Snippet({ text }: { text: string }): React.JSX.Element {
  const parts = text.split(/(\u0001[^\u0002]*\u0002)/g);
  return (
    <>
      {parts.map((p, i) => (p.startsWith('\u0001') ? <mark key={i}>{p.slice(1, -1)}</mark> : <Fragment key={i}>{p}</Fragment>))}
    </>
  );
}

/** Highlight query terms inside arbitrary text (same matching rules as the index). */
export function Highlighted({ text, query }: { text: string; query: string | undefined }): React.JSX.Element {
  const ranges = query ? matchRanges(text, parseQuery(query)) : [];
  if (!ranges.length) return <>{text}</>;
  const out: React.ReactNode[] = [];
  let at = 0;
  ranges.forEach(([s, e], i) => {
    if (s > at) out.push(<Fragment key={`t${i}`}>{text.slice(at, s)}</Fragment>);
    out.push(<mark key={`m${i}`}>{text.slice(s, e)}</mark>);
    at = e;
  });
  if (at < text.length) out.push(<Fragment key="end">{text.slice(at)}</Fragment>);
  return <>{out}</>;
}

export function SearchView(props: { results: SearchResults | null; busy: boolean; onOpen: (hit: SearchHit) => void }): React.JSX.Element {
  const { results, busy, onOpen } = props;
  if (!results) return <p className="muted center">{busy ? 'Searching…' : ''}</p>;
  if (!results.hits.length)
    return (
      <div className="search-empty">
        <h2>No matches for “{results.query}”</h2>
        <p className="muted">
          Searches both handwriting transcriptions (the MobiScribe's and this app's), notebook titles, folders, and memos. Words
          match by their beginning, so “meet” finds “meeting”. Use quotes for an exact phrase.
        </p>
      </div>
    );
  // Group by notebook, keeping rank order of first appearance.
  const groups = new Map<string, SearchHit[]>();
  for (const h of results.hits) groups.set(h.notebookUuid, [...(groups.get(h.notebookUuid) ?? []), h]);
  return (
    <div className="search-results" data-testid="search-results">
      <p className="muted small">
        {results.total} {results.total === 1 ? 'match' : 'matches'}
        {results.truncated ? ' (showing the best 1000)' : ''}
      </p>
      {[...groups.values()].map((hits) => {
        const first = hits[0]!;
        return (
          <section key={first.notebookUuid} className="sr-group">
            <h3>
              {first.notebookTitle}
              <span className="muted small">
                {' '}
                · {first.folderPath}
                {first.removed ? ' · removed from tablet' : first.inTrash ? ' · tablet trash' : ''}
              </span>
            </h3>
            {hits.map((h) => (
              <button key={`${h.notebookUuid}/${h.pageUuid}`} className="sr-hit" onClick={() => onOpen(h)}>
                <span className="sr-page">{h.pageIdx !== null ? `Page ${h.pageIdx + 1}` : 'Notebook'}</span>
                <span className="sr-body">
                  {h.matches.map((m) => (
                    <span key={m.source} className="sr-match">
                      <span className={`src-badge src-${m.source}`}>{SOURCE_LABEL[m.source]}</span>
                      <span className="sr-snippet">
                        <Snippet text={m.snippet} />
                      </span>
                    </span>
                  ))}
                </span>
              </button>
            ))}
          </section>
        );
      })}
    </div>
  );
}
