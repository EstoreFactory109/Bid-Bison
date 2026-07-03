import React, { useEffect, useState } from 'react';
import { MakeApiCall } from '../../../../apis/make-api-call';
import { DisplayNotification } from '../../../../config';

interface Region {
  name: string;
  marketplace_list: Record<string, string>;
}

interface Props {
  selectedId: string | null;
  onSelect: (id: string, name: string) => void;
  excludeIds?: string[];
}

export default function MarketplaceStep({ selectedId, onSelect, excludeIds = [] }: Props) {
  const [regions, setRegions] = useState<Region[]>([]);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    (MakeApiCall('marketplaces/get-marketplace-by-region', 'get', null, true) as Promise<any>).then((res) => {
      if (res?.status) {
        const body = res?.data as any;
        setRegions(Array.isArray(body) ? body : (body?.data ?? body?.records ?? []));
      } else {
        DisplayNotification('error', 'Error', res?.message || 'Failed to load marketplaces');
      }
      setLoading(false);
    });
  }, []);

  if (loading) {
    return (
      <div className="marketplace-skeleton-grid">
        {Array.from({ length: 8 }).map((_, i) => (
          <div key={i} className="skeleton-card" />
        ))}
      </div>
    );
  }

  return (
    <div className="marketplace-grid">
      {regions.map((region) => (
        <React.Fragment key={region.name}>
          <div className="marketplace-region-label">{region.name}</div>
          {Object.entries(region.marketplace_list).filter(([id]) => !excludeIds.includes(id)).map(([id, name]) => (
            <div
              key={id}
              className={`marketplace-card${selectedId === id ? ' selected' : ''}`}
              onClick={() => onSelect(id, name)}
              role="button"
              aria-pressed={selectedId === id}
              tabIndex={0}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') onSelect(id, name); }}
            >
              <img
                src={`/assets/media/domainImage/${id}.png`}
                alt={name}
                className="marketplace-flag"
                loading="lazy"
                onError={(e) => { (e.target as HTMLImageElement).src = '/assets/media/domainImage/red-flag.png'; }}
              />
              <span className="marketplace-name">{name}</span>
              {selectedId === id && (
                <span className="marketplace-check" aria-hidden="true">
                  <i className="ki-outline ki-check" />
                </span>
              )}
            </div>
          ))}
        </React.Fragment>
      ))}
    </div>
  );
}
