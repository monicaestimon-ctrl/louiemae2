import { useEffect, useRef, useState } from 'react';
import { api } from '../convex/_generated/api';
import type { SheetItem } from '../lib/specSheet';

function Download({ items, label }: { items: SheetItem[]; label: string }) {
  const [state, setState] = useState<'idle' | 'loading' | 'failed'>('idle');
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  async function download() {
    setState('loading');
    try {
      const { prepareDownload } = await import('../lib/specSheetDownload');
      const { blob, filename } = await prepareDownload(items);
      if (!active.current) return;
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = filename;
      document.body.append(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(link.href), 60_000);
      setState('idle');
    } catch {
      if (active.current) setState('failed');
    }
  }
  return (
    <span>
      <button
        className="lnk inline-flex min-h-11 items-center text-sm underline underline-offset-4"
        type="button"
        disabled={state === 'loading'}
        onClick={download}
      >
        {state === 'loading' ? 'Preparing PDF…' : label}
      </button>
      {state === 'failed' && (
        <span role="status" className="block text-sm">
          The current PDF is unavailable. Try again or{' '}
          <a
            className="lnk underline"
            href="mailto:Monica@louiemae.com?subject=Product%20specifications"
          >
            ask Monica for specifications
          </a>
          .
        </span>
      )}
    </span>
  );
}

export function SpecSheetLink({
  productId,
  variantId,
  label = 'Download spec sheet',
}: SheetItem & { label?: string }) {
  if (!productId || !variantId) return null;
  return (
    <Download
      key={JSON.stringify([productId, variantId])}
      items={[{ productId, variantId }]}
      label={label}
    />
  );
}

export function SpecSheetSet({ items }: { items: SheetItem[] }) {
  if (!items.length) return null;
  return (
    <Download
      key={JSON.stringify(items.map((i) => [i.productId, i.variantId]))}
      items={items}
      label="Download project spec sheets"
    />
  );
}

export function RetailSpecSheets({
  productId,
  variants,
  selected,
}: {
  productId: string;
  variants: Array<{ id: string; name: string }>;
  selected?: string;
}) {
  const [available, setAvailable] = useState<{ productId: string; ids: string[] }>();
  useEffect(() => {
    let active = true;
    if (!import.meta.env.VITE_CONVEX_URL) return;
    void import('convex/browser')
      .then(async ({ ConvexHttpClient }) => {
        const client = new ConvexHttpClient(import.meta.env.VITE_CONVEX_URL);
        const ids = await client.query(api.specSheets.retailOptions, { productId });
        if (active) setAvailable({ productId, ids });
      })
      .catch(() => {
        /* An optional document must not break retail checkout. */
      });
    return () => {
      active = false;
    };
  }, [productId]);
  if (available?.productId !== productId) return null;
  const matches = variants.filter(
    (o) => available.ids.includes(o.id) && (!selected || selected === o.id)
  );
  return (
    <>
      {matches.map((o) => (
        <div key={o.id}>
          <SpecSheetLink
            productId={productId}
            variantId={o.id}
            label={!selected && variants.length > 1 ? 'Download spec sheet · ' + o.name : undefined}
          />
        </div>
      ))}
    </>
  );
}
