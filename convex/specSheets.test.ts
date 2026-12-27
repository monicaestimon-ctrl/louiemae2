// @vitest-environment node
/// <reference types="vite/client" />
import { convexToJson } from 'convex/values';
import { expect, it } from 'vitest';
import { convexTest } from 'convex-test';
import schema from './schema';
import { api, internal } from './_generated/api';
import { blankCommerceDraft } from '../lib/commerce';

const modules = import.meta.glob(['./**/*.ts', './_generated/*.js']);
const image = 'https://public.convex.cloud/api/storage/oak';
const snapshot = {
  name: 'Rowan Chair',
  category: 'Seating',
  description: 'Commercial-grade. Wholesale $100.',
  images: [image],
  facts:
    'Materials: Oak\nWholesale: 18000\nCare: Ask buyer@private.example\nFinish: $250\nAssembly: Yes',
  variants: [
    { id: 'oak', name: 'Oak', minimum: 1, increment: 1, price: 18000, image },
    { id: 'black', name: 'Black', minimum: 2, increment: 2, price: 22000, image: image + '-black' },
  ],
};

it('reads only current published public fields, without pricing or inventory dependencies', async () => {
  const t = convexTest(schema, modules);
  const { productId, house } = await t.run(async (ctx) => {
    const productId = await ctx.db.insert('commerceProducts', {
      provider: 'ashcroft',
      sourceKey: 'secret',
      draft: { ...blankCommerceDraft(), facts: 'Materials: UNPUBLISHED' },
      revision: 99,
      updatedAt: 20,
    });
    const fields = { productId, published: true, revision: 1, updatedAt: 10, snapshot };
    const house = await ctx.db.insert('commerceListings', { ...fields, channel: 'house' });
    await ctx.db.insert('commerceListings', {
      ...fields,
      channel: 'retail',
      snapshot: { ...snapshot, variants: snapshot.variants.slice(0, 1) },
    });
    return { productId, house };
  });
  const item = { productId, variantId: 'black' };
  expect(await t.query(api.specSheets.retailOptions, { productId })).toEqual(['oak']);
  const sheet = await t.query(api.specSheets.get, item);
  expect(sheet).toMatchObject({
    revision: 1,
    image: image + '-black',
    option: 'Black',
    use: 'Commercial use unconfirmed',
  });
  expect(sheet?.url).toContain('/trade#p/');
  expect(JSON.stringify(sheet)).not.toMatch(
    /price|wholesale|18000|22000|250|buyer|secret|UNPUBLISHED|grade/i
  );
  expect(await t.query(api.specSheets.get, { productId, variantId: 'retired' })).toBeNull();
  const fileId = await t.run(ctx => ctx.storage.store(new Blob(['test PDF'])));
  await t.mutation(internal.specSheets.record, { ...item, source: JSON.stringify(convexToJson(sheet)), fileId });
  expect(await t.query(internal.specSheets.currentFile, item)).toBe(fileId);
  expect(await t.action(api.specSheets.download, item)).toBeInstanceOf(ArrayBuffer);
  const review = await t.query(internal.specSheets.reviewPage, {
    paginationOpts: { numItems: 5, cursor: null },
  });
  expect(review.page.map((s) => s.variantId)).toEqual(['oak', 'black']);
  await t.run((ctx) =>
    ctx.db.patch(house, { revision: 2, snapshot: { ...snapshot, facts: 'Finish: Walnut' } })
  );
  expect(await t.action(api.specSheets.download, item)).toBeNull();
  expect((await t.query(api.specSheets.get, item))?.rows).toContainEqual(['Finish', 'Walnut']);
  await t.run((ctx) => ctx.db.patch(house, { published: false }));
  expect(await t.query(api.specSheets.get, item)).toBeNull();
  expect(await t.query(api.specSheets.retailOptions, { productId })).toEqual([]);
});

it('keeps unavailable Zuo packs with exact reviewed public photos, and withdraws revoked images', async () => {
  const t = convexTest(schema, modules);
  const { productId, variantId, assetId } = await t.run(async (ctx) => {
    const productId = await ctx.db.insert('commerceProducts', {
      provider: 'zuo',
      sourceKey: 'fixture',
      draft: blankCommerceDraft(),
      revision: 1,
      updatedAt: 1,
    });
    const supplierId = await ctx.db.insert('catSuppliers', {
      code: 'zuo',
      name: 'Zuo',
      publicAttributionAllowed: false,
      fulfillmentRoute: 'manual_dealer_zuo',
      freshnessKey: 'default',
      createdAt: 1,
    });
    const variantId = await ctx.db.insert('catVariants', {
      productId,
      supplierId,
      supplierSku: 'PRIVATE-SKU',
      packId: 'two',
      optionKey: 'oak',
      supplierVariantName: 'private',
      louieMaeVariantName: 'Oak',
      piecesPerPack: 2,
      orderMinimumPacks: 1,
      orderIncrementPacks: 1,
      availability: 'out_of_stock',
      fulfillmentRoute: 'manual_dealer_zuo',
      holds: [],
      createdAt: 1,
      updatedAt: 1,
    });
    const storageId = await ctx.storage.store(new Blob(['image']));
    const url = (await ctx.storage.getUrl(storageId))!;
    const assetId = await ctx.db.insert('catMediaAssets', {
      productId,
      variantId,
      role: 'hero',
      storageId,
      derivatives: [],
      contentHash: 'fixture',
      mime: 'image/jpeg',
      width: 1000,
      height: 1000,
      bytes: 5,
      sourceUrl: 'https://example.com/private.jpg',
      rights: {
        basis: 'Approved public image',
        attributionRequired: false,
        privateOriginal: false,
      },
      altText: 'Oak chair',
      verifiedAgainst: { sku: 'PRIVATE-SKU', pack: 'two' },
      status: 'verified',
      createdAt: 1,
    });
    await ctx.db.insert('commerceListings', {
      productId,
      published: true,
      revision: 1,
      updatedAt: 1,
      channel: 'house',
      snapshot: {
        ...snapshot,
        images: [url],
        imageMedia: [{ url, altText: 'Oak chair', variantIds: [variantId], renditions: [] }],
        variants: [{ ...snapshot.variants[0], id: variantId, image: url }],
      },
    });
    return { productId, variantId, assetId };
  });
  const result = await t.query(api.specSheets.get, { productId, variantId });
  expect(JSON.stringify(result)).toContain('2 pieces per pack');
  expect(JSON.stringify(result)).not.toMatch(/private/i);
  await t.run((ctx) => ctx.db.patch(assetId, { status: 'rejected' }));
  expect(await t.query(api.specSheets.get, { productId, variantId })).toBeNull();
});
