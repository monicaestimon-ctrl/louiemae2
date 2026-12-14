import { useEffect, useRef, useState } from 'react';

export interface HeaderSearchProps {
  query: string;
  imageSearching?: boolean;
  onSubmit: (query: string) => void;
  onClear: () => void;
  onImageSearch: (file: File) => void;
}

const iconProps = {
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 1.6,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
  'aria-hidden': true as const,
};

/** Header search input synced with Discover query state, with clear button and photo-search loading indicator. */
export function HeaderSearch({
  query,
  imageSearching = false,
  onSubmit,
  onClear,
  onImageSearch,
}: HeaderSearchProps) {
  const [draft, setDraft] = useState(query);
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setDraft(query);
  }, [query]);

  return (
    <form
      className="search"
      role="search"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit(draft);
      }}
    >
      <svg {...iconProps}>
        <circle cx="11" cy="11" r="6.5" />
        <path d="m20 20-4.2-4.2" />
      </svg>
      <input
        aria-label="Search pieces, materials, spaces"
        placeholder="Search cognac leather, café benches, bouclé…"
        value={draft}
        onChange={(e) => setDraft(e.target.value)}
      />
      {draft && (
        <button
          type="button"
          className="ib"
          title="Clear search"
          aria-label="Clear search"
          onClick={() => {
            setDraft('');
            onClear();
          }}
        >
          <svg {...iconProps} width={16} height={16}>
            <path d="M6 6l12 12M18 6 6 18" />
          </svg>
        </button>
      )}
      <button
        type="button"
        className="ib"
        title={imageSearching ? 'Matching photo tones…' : 'Search with a photo'}
        aria-label={imageSearching ? 'Matching photo tones…' : 'Search with a photo'}
        aria-busy={imageSearching || undefined}
        disabled={imageSearching}
        onClick={() => fileRef.current?.click()}
      >
        {imageSearching ? (
          <svg {...iconProps} className="holm-spin">
            <path d="M21 12a9 9 0 1 1-6.219-8.56" />
          </svg>
        ) : (
          <svg {...iconProps}>
            <path d="M4 8h3l2-2.5h6L17 8h3v11H4z" />
            <circle cx="12" cy="13" r="3.5" />
          </svg>
        )}
      </button>
      {imageSearching && (
        <span className="sr" role="status" aria-live="polite">
          Matching photo tones…
        </span>
      )}
      <input
        ref={fileRef}
        type="file"
        accept="image/*"
        hidden
        onChange={(e) => {
          const selected = e.target.files?.[0];
          if (selected) onImageSearch(selected);
          e.target.value = '';
        }}
      />
    </form>
  );
}
