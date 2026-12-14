// @vitest-environment node
/// <reference types="vite/client" />
import { expect, it } from 'vitest';
import { convexTest } from 'convex-test';
import schema from './schema';
import { api, internal } from './_generated/api';
import { blankCommerceDraft, listingSnapshot } from '../lib/commerce';

const modules = import.meta.glob(['./**/*.ts', './_generated/*.js']);

it('finds decor related pieces past the first 12 furniture listings, prefers same category, and excludes the current item', async () => {
  const t = convexTest(schema, modules);
  const ids = await t.run(async (ctx) => {
    const add = async (key: string, name: string, category: string, sku: string) => {
      const draft = {
        ...blankCommerceDraft(),
        name,
        category,
        description: 'Fixture piece.',
        images: [`https://example.com/${key}.jpg`],
        factsApproved: true,
        imagesApproved: true,
        variants: [
          {
            id: 'v1',
            name: 'Default',
            sku,
            cost: 200,
            minimum: 1,
            increment: 1,
            retail: 60000,
            commercial: 45000,
          },
        ],
      };
      const productId = await ctx.db.insert('commerceProducts', {
        provider: 'ashcroft',
        sourceKey: `ashcroft:${key}`,
        draft,
        revision: 1,
        updatedAt: 1,
      });
      await ctx.db.insert('commerceListings', {
        productId,
        channel: 'retail',
        published: true,
        revision: 1,
        snapshot: listingSnapshot(draft, 'ashcroft', 'retail'),
        fulfillment: draft.variants,
        updatedAt: 1,
      });
      return productId;
    };

    const furniture: string[] = [];
    for (let i = 0; i < 15; i++) {
      furniture.push(await add(`sofa-${i}`, `Fixture Sofa ${i}`, 'Sofas', `SOF-${i}`));
    }
    const lamp1 = await add('lamp-1', 'Linen Table Lamp', 'Table Lamps', 'LMP-1');
    const sconce = await add('lamp-2', 'Brass Wall Sconce', 'Lighting', 'LMP-2');
    const lamp3 = await add('lamp-3', 'Ceramic Table Lamp', 'Table Lamps', 'LMP-3');
    const lamp4 = await add('lamp-4', 'Floor Lamp', 'Floor Lamps', 'LMP-4');
    const lamp5 = await add('lamp-5', 'Stone Table Lamp', 'Table Lamps', 'LMP-5');
    return { furniture, lamp1, sconce, lamp3, lamp4, lamp5 };
  });

  await t.mutation(internal.ashcroftInventory.reconcile, {
    source: 'Related pieces test inventory',
    sha256: 'b'.repeat(64),
    observedAt: Date.now(),
    rows: [
      ...Array.from({ length: 15 }, (_, i) => ({ sku: `SOF-${i}`, quantity: 5 })),
      ...['LMP-1', 'LMP-2', 'LMP-3', 'LMP-4', 'LMP-5'].map((sku) => ({ sku, quantity: 5 })),
    ],
  });

  const decor = await t.query(api.retailLaunch.relatedPieces, {
    id: ids.lamp1,
    collection: 'decor',
    category: 'Table Lamps',
  });
  expect(decor).toHaveLength(4);
  expect(decor.map((item) => item._id)).not.toContain(ids.lamp1);
  // Same-category Table Lamps (lamp3, lamp5) appear before other decor items (sconce, lamp4).
  expect(decor.slice(0, 2).map((item) => item._id)).toEqual([ids.lamp3, ids.lamp5]);
  expect(decor.slice(2).map((item) => item._id)).toEqual([ids.sconce, ids.lamp4]);

  const furniture = await t.query(api.retailLaunch.relatedPieces, {
    id: ids.furniture[0],
    collection: 'furniture',
    category: 'Sofas',
  });
  expect(furniture).toHaveLength(4);
  expect(furniture.map((item) => item._id)).not.toContain(ids.furniture[0]);
});
