import type { GeoPointFeature, NavigationLayerId } from '@zlayer/contracts';
import type { NavigationMatch } from './use-search';
import { featureIdent, featureKey, featureSubtitle } from '@zlayer/domain';
import { navigationIssueMessages, type NavigationIssue } from '../api';
import { useRef } from 'react';
import { useBackDismiss } from '../../../core/ui/pwa-back';

type SearchBoxProps = {
  query: string;
  results: NavigationMatch[];
  loading?: boolean;
  unavailable?: NavigationLayerId[];
  issues?: NavigationIssue[];
  stationError?: string | undefined;
  onQueryChange: (query: string) => void;
  onSelect: (feature: GeoPointFeature) => void;
};

export function SearchBox({ query, results, loading = false, unavailable = [], issues = [], stationError, onQueryChange, onSelect }: SearchBoxProps) {
  const root = useRef<HTMLDivElement>(null);
  const coordinate = results[0]?.layer === 'coordinate' ? results[0].feature : undefined;
  useBackDismiss(!!query, root, () => onQueryChange(''));
  return (
    <div ref={root} className="search">
      <input
        value={query}
        onChange={(event) => onQueryChange(event.target.value)}
        onKeyDown={event => {
          if (coordinate && event.key === 'Enter' && !event.nativeEvent.isComposing) onSelect(coordinate);
        }}
        placeholder="Airport, fix, NAVAID or GPS"
        aria-label="Search navigation data"
      />
      {query && (
        <button
          className="clear-button"
          type="button"
          onClick={() => onQueryChange('')}
          aria-label="Clear search"
        >
          ×
        </button>
      )}
      {(loading || results.length > 0 || unavailable.length > 0 || issues.length > 0 || query.length >= 2 && stationError) && (
        <div className="search-results">
          {loading && !coordinate && <p className="search-status" role="status">
            {results.length ? 'Loading more results…' : 'Searching…'}
          </p>}
          {!coordinate && query.length >= 2 && stationError && <p className="search-warning" role="status">Global airport stations: {stationError}</p>}
          {issues.length > 0 ? <p className="search-warning" role="status">
            Partial results: {navigationIssueMessages(issues).join(' ')} Reconnect or repair the affected download.
          </p> : unavailable.length > 0 && <p className="search-warning" role="status">
            Partial results: {unavailable.join(', ')} unavailable. Reconnect to load missing data.
          </p>}
          {results.map((result) => (
            <button
              key={`${result.layer}-${featureKey(result.feature)}`}
              type="button"
              onClick={() => onSelect(result.feature)}
            >
              <span className={`result-glyph is-${result.layer}`} />
              <span className="search-result-copy">
                <strong>{featureIdent(result.feature)}</strong>
                <em>{result.layer.replace('-', ' ')}</em>
                <small>{featureSubtitle(result.feature)}</small>
              </span>
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
