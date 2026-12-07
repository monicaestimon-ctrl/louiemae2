import { internalMutation as indexedInternalMutation, mutation as indexedMutation } from './functions';
// Finance evidence authoring. Evidence changes invalidate qualification, never approved prices.
import { v, type ObjectType } from 'convex/values';
import { internalQuery, query } from './_generated/server';
import type { MutationCtx } from './_generated/server';
import { digest as evidenceDigest } from './dlvSecurity';
import { normalizeCartons } from '../lib/shipping/evidence';
import type { Doc, Id } from './_generated/dataModel';
import { requireDeliveryRole } from './dlvAccess';
import { openHold, freshnessPolicy } from './catCore';
import { audit, openReview } from './sysCore';
import { CommerceError } from '../lib/errors';
import { dollarsToMinor } from '../lib/decimal';
import { stableStringify } from '../lib/zuoImport';
import { stagedAllowanceClass } from '../lib/zuoStagedCatalog';
import { activeConfig } from './sysConfig';
import type { PricingAssumptions } from '../lib/config';
import { latestSupplierStock, zuoStockConstraint } from './supplierStockRead';
import { currentObservation } from '../lib/catFreshness';
import { stockView } from '../lib/stockEvidence';

async function applySupplierAvailability(ctx: MutationCtx, variantId: Id<'catVariants'>, dryRun: boolean) {
  const now = Date.now();
  const cv = (await ctx.db.get(variantId))!;
  const stock = cv.currentStockRevisionId ? await ctx.db.get(cv.currentStockRevisionId) : null;
  const observations = await latestSupplierStock(ctx, variantId);
  const binary = currentObservation(await ctx.db.query('catSourceObservations')
    .withIndex('by_variant_field_observed', q => q.eq('variantId', variantId).eq('field', 'stock')).order('desc').take(20), 'stock', now);
  let stockObservedAt = binary && binary !== 'conflict' ? binary.observedAt : undefined;
  if (cv.currentStockRevisionId) {
    const supplier = await ctx.db.get(cv.supplierId);
    // The same policy/default and validation as evaluation. This reconciliation
    // can only withdraw stock, so it remains usable before policy activation.
    const policy = await freshnessPolicy(ctx, supplier?.freshnessKey ?? 'freshness-default', true);
    const validated = stockView(stock, cv.warehouseId, cv.piecesPerPack, now,
      policy.stockSyncMaxHours * 3600000, cv.orderMinimumPacks,
      await evidenceDigest(cv.warehouseId ? await ctx.db.get(cv.warehouseId) : null));
    stockObservedAt = validated.current ? validated.observedAt : undefined;
  }
  const constraint = await zuoStockConstraint(ctx, variantId, stockObservedAt, now);
  if (!constraint || cv.availability === 'discontinued') return 'unchanged' as const;
  const changed = cv.availability !== constraint.availability || cv.availabilityObservedAt !== constraint.observedAt
    || !cv.holds.includes('STOCK_UNVERIFIED');
  if (dryRun) return changed ? 'ready' as const : 'unchanged' as const;
  await openHold(ctx, variantId, 'STOCK_UNVERIFIED', 'On-hand evidence cannot establish available-to-sell stock.', 'deployment-admin:zuo-source-reconciliation');
  if (!changed) return 'unchanged' as const;
  await ctx.db.patch(variantId, { availability: constraint.availability, availabilityObservedAt: constraint.observedAt, updatedAt: Date.now() });
  await audit(ctx, { actor: 'deployment-admin:zuo-source-reconciliation', action: 'supplier.availability_reconciled',
    entityTable: 'catVariants', entityId: variantId, before: { availability: cv.availability, observedAt: cv.availabilityObservedAt ?? null },
    after: constraint, reason: `Current supplier observations: ${observations.filter(o => o.observedAt === constraint.observedAt).map(o => o._id).join(',')}` });
  return 'applied' as const;
}

/** Correct existing evidence without inventing another supplier file or granting sellability. */
export const reconcileZuoAvailability = indexedInternalMutation({
  args: { dryRun: v.boolean(), rows: v.array(v.object({ variantId: v.id('catVariants'),
    expectedObservationId: v.id('catSourceObservations'), expectedStockRevisionId: v.union(v.id('catStockRevisions'), v.null()) })) },
  handler: async (ctx, a) => {
    if (!a.rows.length || a.rows.length > 20 || new Set(a.rows.map(r => r.variantId)).size !== a.rows.length) throw new CommerceError('INVALID_INPUT');
    const results = [];
    for (const row of a.rows) {
      const cv = await ctx.db.get(row.variantId);
      const supplier = cv ? await ctx.db.get(cv.supplierId) : null;
      const [observation] = await latestSupplierStock(ctx, row.variantId);
      if (!cv || supplier?.code !== 'zuo' || observation?._id !== row.expectedObservationId
        || (cv.currentStockRevisionId ?? null) !== row.expectedStockRevisionId)
        throw new CommerceError('INVALID_INPUT', 'Inventory evidence changed; reconcile again');
      results.push({ sku: cv.supplierSku, status: await applySupplierAvailability(ctx, cv._id, a.dryRun) });
    }
    return { dryRun: a.dryRun, results };
  },
});

const expense = v.union(
  v.object({ state: v.literal('unknown') }),
  v.object({ state: v.literal('confirmed_zero') }),
  v.object({ state: v.literal('amount'), minor: v.number() }),
  v.object({ state: v.literal('owner_estimate'), minor: v.number(), approvalRef: v.string() })
);

export const detail = query({
  args: { variantId: v.id('catVariants') },
  handler: async (ctx, a) => {
    const actor = await requireDeliveryRole(ctx, 'finance');
    const variant = await ctx.db.get(a.variantId);
    if (!variant) throw new CommerceError('INVALID_INPUT', 'Variant not found');
    const current = variant.currentCostRevisionId
      ? await ctx.db.get(variant.currentCostRevisionId)
      : null;
    const history = await ctx.db
      .query('catCostRevisions')
      .withIndex('by_variant_effective', (q) => q.eq('variantId', a.variantId))
      .order('desc')
      .take(20);
    const supplier = await ctx.db.get(variant.supplierId);
    return { variant, current, history, supplierCode: supplier?.code ?? null, canApproveMap: actor.approver,
      canApproveOwnerEstimate: supplier?.code === 'ashcroft' && actor.approver };
  },
});

const costArgs = {
    variantId: v.id('catVariants'),
    expectedRevisionId: v.union(v.id('catCostRevisions'), v.null()),
    requestKey: v.string(),
    wholesaleUsd: v.union(v.string(), v.null()),
    wholesaleUnitBasis: v.optional(v.union(v.literal('piece'), v.literal('selling_unit'))),
    verified: v.boolean(),
    supplierRefresh: v.optional(v.boolean()),
    supplierExpenseEvidence: v.optional(v.object({ duties: v.optional(v.string()), inbound: v.optional(v.string()), fees: v.optional(v.string()) })),
    observedAt: v.number(),
    duties: expense,
    inbound: expense,
    fees: expense,
    map: v.union(
      v.object({ state: v.literal('unknown') }),
      v.object({ state: v.literal('not_applicable') }),
      v.object({
        state: v.literal('explicit_sku'),
        minor: v.number(),
        basis: v.union(v.literal('piece'), v.literal('pack')),
      })
    ),
    evidence: v.string(),
    note: v.string(),
};

export const recordCost = indexedMutation({
  args: costArgs,
  handler: async (ctx, a) => saveCostEvidence(ctx, a, await requireDeliveryRole(ctx, 'finance')),
});

async function saveCostEvidence(ctx: MutationCtx, a: ObjectType<typeof costArgs>, actor: { email: string; approver: boolean }) {
    const now = Date.now();
    if (
      !/^[\w-]{8,80}$/.test(a.requestKey) ||
      !a.evidence.trim() ||
      a.evidence.length > 1000 ||
      !a.note.trim() ||
      a.note.length > 1000
    )
      throw new CommerceError(
        'INVALID_INPUT',
        'A bounded request key, source reference and review note are required'
      );
    if (!Number.isSafeInteger(a.observedAt) || a.observedAt <= 0 || a.observedAt > now)
      throw new CommerceError('INVALID_INPUT', 'Source observation time must be in the past');
    const digest = async (value: string) =>
      Array.from(
        new Uint8Array(
          await globalThis.crypto.subtle.digest(
            'SHA-256',
            new globalThis.TextEncoder().encode(value)
          )
        ),
        (b) => b.toString(16).padStart(2, '0')
      ).join('');
    const key = `catalog-cost:${await digest(actor.email)}:${a.variantId}:${a.requestKey}`;
    const scope = stableStringify(a);
    const variant = await ctx.db.get(a.variantId);
    if (!variant) throw new CommerceError('INVALID_INPUT', 'Variant not found');
    const supplier = await ctx.db.get(variant.supplierId);
    const hasEstimate = [a.duties, a.inbound, a.fees].some(e => e.state === 'owner_estimate');
    if (hasEstimate && supplier?.code !== 'ashcroft')
      throw new CommerceError('INVALID_INPUT', 'Owner expense estimates require an Ashcroft variant');
    const prior = await ctx.db
      .query('sysIdempotencyKeys')
      .withIndex('by_key', (q) => q.eq('key', key))
      .first();
    if (prior) {
      if (prior.scope !== scope || !prior.resultRef)
        throw new CommerceError('INVALID_INPUT', 'Retry differs from the saved evidence');
      return prior.resultRef as Id<'catCostRevisions'>;
    }
    const unitBasis = a.wholesaleUnitBasis ?? (supplier?.code === 'zuo' ? 'piece' : undefined);
    if (!unitBasis || (supplier?.code === 'ashcroft' && unitBasis !== 'selling_unit') || (supplier?.code === 'zuo' && unitBasis !== 'piece'))
      throw new CommerceError('INVALID_INPUT', 'Confirm supplier wholesale unit basis: Zuo per piece; Ashcroft per selling unit');
    if (supplier?.code === 'ashcroft' && a.map.state === 'explicit_sku' && a.map.basis !== 'pack')
      throw new CommerceError('INVALID_INPUT', 'Ashcroft MAP must be recorded per selling unit, not unverified physical contents');
    if ((variant.currentCostRevisionId ?? null) !== a.expectedRevisionId)
      throw new CommerceError(
        'INVALID_INPUT',
        'Cost evidence changed. Reload the latest revision before saving.'
      );
    const old = variant.currentCostRevisionId
      ? await ctx.db.get(variant.currentCostRevisionId)
      : null;
    // Recording an exemption is a policy decision, including renewed evidence for an old exemption.
    if (a.map.state === 'not_applicable' && !actor.approver)
      throw new CommerceError(
        'FORBIDDEN',
        'A MAP exemption requires an approver and written evidence'
      );
    let wholesaleMinor: number | null = null;
    if (a.wholesaleUsd !== null) {
      if (!/^\d{1,9}(\.\d{1,6})?$/.test(a.wholesaleUsd))
        throw new CommerceError(
          'INVALID_INPUT',
          'Use a positive USD cost with at most six decimal places'
        );
      wholesaleMinor = dollarsToMinor(a.wholesaleUsd, 'ceil');
      if (wholesaleMinor <= 0)
        throw new CommerceError(
          'INVALID_INPUT',
          'Wholesale must be positive or explicitly unknown'
        );
    }
    if (a.verified && wholesaleMinor === null)
      throw new CommerceError('INVALID_INPUT', 'Unknown wholesale cannot be verified');
    const preserveSupplier = supplier?.code === 'ashcroft' && old &&
      (hasEstimate || old.dutiesEstimate || old.inboundEstimate || old.feesEstimate) && !a.supplierRefresh;
    if (preserveSupplier && (wholesaleMinor !== old.wholesaleMinor || unitBasis !== old.wholesaleUnitBasis ||
      (a.map.state === 'explicit_sku' ? a.map.minor : null) !== old.mapMinor ||
      (a.map.state === 'explicit_sku' ? 'applies' : a.map.state) !== old.mapApplicability ||
      (a.map.state === 'explicit_sku' && a.map.basis !== old.mapUnitBasis)))
      throw new CommerceError('INVALID_INPUT', 'Explicit supplier refresh required to change wholesale or MAP');
    function unpack(e: typeof a.duties, oldMinor: number | null | undefined, priorEstimate: Doc<'catCostRevisions'>['dutiesEstimate'], field: 'duties' | 'inbound' | 'fees') {
      if (e.state === 'owner_estimate') {
        if (!Number.isSafeInteger(e.minor) || e.minor < 0 || e.minor > 100_000_000)
          throw new CommerceError('INVALID_INPUT', 'Owner estimates require 0 to 100,000,000 whole cents');
        const approvalRef = e.approvalRef.trim();
        if (!approvalRef || e.approvalRef.length > 1000)
          throw new CommerceError('INVALID_INPUT', 'Enter an approval reference of up to 1,000 characters');
        const unchanged = oldMinor === e.minor && priorEstimate?.approvalRef === approvalRef;
        if (!unchanged && !actor.approver)
          throw new CommerceError('FORBIDDEN', 'An owner expense estimate requires an approver');
        const estimate = unchanged
          ? priorEstimate : { state: e.state, approvalRef, approvedBy: actor.email, approvedAt: now };
        return { minor: e.minor, zero: false, estimate };
      }
      if (priorEstimate && (e.state === 'amount' || e.state === 'confirmed_zero')) {
        const reference = a.supplierExpenseEvidence?.[field];
        if (!reference?.trim() || reference.length > 1000)
          throw new CommerceError('INVALID_INPUT', 'Replacing an estimate requires explicit supplier expense evidence');
      }
      if (
        e.state === 'amount' &&
        (!Number.isSafeInteger(e.minor) || e.minor <= 0 || e.minor > 100_000_000)
      )
        throw new CommerceError(
          'INVALID_INPUT',
          'Expenses must be positive whole cents, confirmed zero, or unknown'
        );
      return { minor: e.state === 'amount' ? e.minor : null, zero: e.state === 'confirmed_zero' };
    }
    const duties = unpack(a.duties, old?.dutiesMinor, old?.dutiesEstimate, 'duties'),
      inbound = unpack(a.inbound, old?.inboundFreightMinor, old?.inboundEstimate, 'inbound'),
      fees = unpack(a.fees, old?.supplierFeesMinor, old?.feesEstimate, 'fees');
    if (
      a.map.state === 'explicit_sku' &&
      (!Number.isSafeInteger(a.map.minor) || a.map.minor <= 0 || a.map.minor > 100_000_000)
    )
      throw new CommerceError(
        'INVALID_INPUT',
        'Explicit MAP must be positive whole cents; zero is not an exemption'
      );
    const observationIds: Id<'catSourceObservations'>[] = [];
    if (preserveSupplier) for (const id of old.observationIds) {
      const observation = await ctx.db.get(id);
      if (observation && (observation.field === 'wholesale' || observation.field === 'map')) observationIds.push(id);
    }
    for (const [field, value] of [
      ['wholesale', a.wholesaleUsd ?? 'unknown'],
      ['map', a.map.state === 'explicit_sku' ? String(a.map.minor / 100) : a.map.state],
      ['cost_expenses', stableStringify({ duties: a.duties, inbound: a.inbound, fees: a.fees, supplierExpenseEvidence: a.supplierExpenseEvidence ?? null })],
    ]) {
      if (preserveSupplier && field !== 'cost_expenses') continue;
      const estimatedExpenses = field === 'cost_expenses' && hasEstimate;
      observationIds.push(
        await ctx.db.insert('catSourceObservations', {
          supplierId: variant.supplierId,
          variantId: variant._id,
          supplierSku: variant.supplierSku,
          field,
          extractedValue: value,
          unit:
            field === 'wholesale'
              ? `USD_per_${unitBasis}`
              : field === 'map' && a.map.state === 'explicit_sku'
                ? `USD_per_${a.map.basis}`
                : 'source_state',
          sourceFile: estimatedExpenses ? `${a.evidence.trim()} | owner estimates: internal expense review` : a.evidence.trim(),
          observedAt: estimatedExpenses ? now : a.observedAt,
          contentHash: await digest(`${key}:${field}:${scope}`),
          verifier: actor.email,
          confidence: a.verified && !estimatedExpenses ? 'confirmed' : 'unverified',
          createdAt: now,
        })
      );
    }
    const id = await ctx.db.insert('catCostRevisions', {
      variantId: variant._id,
      wholesaleMinor,
      wholesaleUnitBasis: unitBasis,
      ...(preserveSupplier ? { wholesalePrecise: old.wholesalePrecise } : a.wholesaleUsd !== null ? { wholesalePrecise: a.wholesaleUsd } : {}),
      currency: 'USD',
      dutiesMinor: duties.minor,
      dutiesConfirmedZero: duties.zero,
      dutiesEstimate: duties.estimate,
      inboundFreightMinor: inbound.minor,
      inboundConfirmedZero: inbound.zero,
      inboundEstimate: inbound.estimate,
      supplierFeesMinor: fees.minor,
      feesConfirmedZero: fees.zero,
      feesEstimate: fees.estimate,
      mapMinor: a.map.state === 'explicit_sku' ? a.map.minor : null,
      mapUnitBasis: a.map.state === 'explicit_sku' ? a.map.basis : 'piece',
      mapSource: a.map.state === 'explicit_sku' ? 'explicit_sku' : 'none',
      mapApplicability: a.map.state === 'explicit_sku' ? 'applies' : a.map.state,
      costSource: preserveSupplier ? old.costSource : a.evidence.trim(),
      ...(preserveSupplier ? { verifiedAt: old.verifiedAt } : a.verified ? { verifiedAt: a.observedAt } : {}),
      observationIds,
      createdAt: now,
      createdBy: actor.email,
      effectiveFrom: now,
      source: 'finance-evidence',
    });
    if (old) await ctx.db.patch(old._id, { effectiveTo: now });
    await ctx.db.patch(variant._id, { currentCostRevisionId: id, updatedAt: now });
    await openHold(
      ctx,
      variant._id,
      'MANUAL',
      'Cost evidence changed; requalification and explicit release review required.',
      actor.email
    );
    await openReview(
      ctx,
      'cost_evidence_changed',
      'catVariants',
      variant._id,
      `Revision ${id}; ${a.note.trim()}`
    );
    await audit(ctx, {
      actor: actor.email,
      action: 'cost.evidence',
      entityTable: 'catVariants',
      entityId: variant._id,
      before: old?._id ?? null,
      after: id,
      reason: a.note.trim(),
      requestId: a.requestKey,
    });
    await ctx.db.insert('sysIdempotencyKeys', { key, scope, resultRef: id, createdAt: now });
    return id;
}

export const supplierSourceSnapshot = internalQuery({
  args: { variantIds: v.array(v.id('catVariants')) },
  handler: async (ctx, a) => {
    if (a.variantIds.length < 1 || a.variantIds.length > 20) throw new CommerceError('INVALID_INPUT');
    return Promise.all(a.variantIds.map(async id => {
      const cv = await ctx.db.get(id);
      const supplier = cv ? await ctx.db.get(cv.supplierId) : null;
      if (!cv || supplier?.code !== 'zuo') throw new CommerceError('INVALID_INPUT');
      const cartons = await ctx.db.query('catCartons').withIndex('by_variant', q => q.eq('variantId', id)).collect();
      const [inventory] = await latestSupplierStock(ctx, id);
      return { variantId: id, sku: cv.supplierSku, piecesPerPack: cv.piecesPerPack,
        inventoryObservationId: inventory?._id ?? null, stockRevisionId: cv.currentStockRevisionId ?? null,
        costRevisionId: cv.currentCostRevisionId ?? null, cartonFingerprint: await evidenceDigest(cartons) };
    }));
  },
});

/** Deployment-admin reconciliation of a reviewed supplier file, never a publication endpoint. */
export const reconcileZuoSource = indexedInternalMutation({
  args: {
    dryRun: v.boolean(),
    sourceSha256: v.string(),
    sourceName: v.string(),
    sourceObservedAt: v.number(),
    inventorySha256: v.string(),
    inventoryObservedAt: v.number(),
    rows: v.array(v.object({
      variantId: v.id('catVariants'), sku: v.string(), piecesPerPack: v.number(), sourceRow: v.number(),
      expectedCostRevisionId: v.union(v.id('catCostRevisions'), v.null()),
      expectedCartonFingerprint: v.string(),
      wholesaleUsd: v.string(), mapPackMinor: v.union(v.number(), v.null()),
      status: v.union(v.literal('ACTIVE'), v.literal('MD'), v.literal('DISC')),
      caOnHand: v.union(v.number(), v.null()), flOnHand: v.union(v.number(), v.null()),
      cartons: v.array(v.object({ length: v.string(), width: v.string(), height: v.string(), weight: v.string(),
        supplierMethod: v.union(v.literal('ground'), v.literal('ltl')) })),
    })),
  },
  handler: async (ctx, a) => {
    const actor = { email: 'deployment-admin:zuo-source-reconciliation', approver: false };
    const now = Date.now();
    if (!/^[a-f0-9]{64}$/.test(a.sourceSha256) || !/^[a-f0-9]{64}$/.test(a.inventorySha256) ||
      !a.sourceName.trim() || a.sourceName.length > 180 || a.rows.length < 1 || a.rows.length > 20 ||
      new Set(a.rows.map(r => r.variantId)).size !== a.rows.length ||
      [a.sourceObservedAt, a.inventoryObservedAt].some(t => !Number.isSafeInteger(t) || t <= 0 || t > now))
      throw new CommerceError('INVALID_INPUT', 'Invalid source manifest');
    const results = [];
    for (const row of a.rows) {
      const cv = await ctx.db.get(row.variantId);
      const supplier = cv ? await ctx.db.get(cv.supplierId) : null;
      if (!cv || supplier?.code !== 'zuo' || cv.supplierSku !== row.sku || cv.piecesPerPack !== row.piecesPerPack ||
        !Number.isSafeInteger(row.sourceRow) || row.sourceRow < 2 ||
        (row.mapPackMinor !== null && (!Number.isSafeInteger(row.mapPackMinor) || row.mapPackMinor < 0)) ||
        [row.caOnHand, row.flOnHand].some(q => q !== null && (!Number.isSafeInteger(q) || q < 0)) ||
        !/^\d{1,9}(\.\d{1,6})?$/.test(row.wholesaleUsd) || dollarsToMinor(row.wholesaleUsd, 'ceil') <= 0)
        throw new CommerceError('INVALID_INPUT', 'Supplier SKU, pack or source value mismatch');
      const cartons = normalizeCartons(row.cartons.map(c => ({ ...c, count: 1, dimensionsUnit: 'in', weightUnit: 'lb' })));
      const scope = await evidenceDigest({ ...a, dryRun: undefined, rows: undefined, row });
      const key = `zuo-source-v1:${a.sourceSha256}:${a.inventorySha256}:${cv._id}`;
      const prior = await ctx.db.query('sysIdempotencyKeys').withIndex('by_key', q => q.eq('key', key)).first();
      if (prior) {
        if (prior.scope !== scope) throw new CommerceError('INVALID_INPUT', 'Source retry differs');
        results.push({ sku: row.sku, status: 'already_applied' as const });
        continue;
      }
      if ((cv.currentCostRevisionId ?? null) !== row.expectedCostRevisionId)
        throw new CommerceError('INVALID_INPUT', 'Current cost changed; reconcile again');
      const old = cv.currentCostRevisionId ? await ctx.db.get(cv.currentCostRevisionId) : null;
      const [latestInventory] = await latestSupplierStock(ctx, cv._id);
      if ((old?.verifiedAt !== undefined && old.verifiedAt > a.sourceObservedAt)
        || (latestInventory && latestInventory.observedAt > a.inventoryObservedAt))
        throw new CommerceError('INVALID_INPUT', 'An older supplier source cannot replace newer evidence');
      const oldCartons = await ctx.db.query('catCartons').withIndex('by_variant', q => q.eq('variantId', cv._id)).collect();
      if (await evidenceDigest(oldCartons) !== row.expectedCartonFingerprint)
        throw new CommerceError('INVALID_INPUT', 'Shipping evidence changed; reconcile again');
      if (a.dryRun) {
        results.push({ sku: row.sku, status: 'ready' as const });
        continue;
      }
      // Unknown expenses stay unknown, and source refresh cannot approve exemptions or prices.
      const expenseState = (minor: number | null | undefined, zero: boolean | undefined) =>
        minor !== null && minor !== undefined && minor > 0 ? { state: 'amount' as const, minor } :
          zero || minor === 0 ? { state: 'confirmed_zero' as const } : { state: 'unknown' as const };
      const source = `${a.sourceName}; SHA256 ${a.sourceSha256}; row ${row.sourceRow}; SKU ${row.sku}`;
      const costId = await saveCostEvidence(ctx, {
        variantId: cv._id, expectedRevisionId: row.expectedCostRevisionId, requestKey: `source-${scope.slice(0,64)}`,
        wholesaleUsd: row.wholesaleUsd, verified: true, observedAt: a.sourceObservedAt,
        duties: expenseState(old?.dutiesMinor, old?.dutiesConfirmedZero),
        inbound: expenseState(old?.inboundFreightMinor, old?.inboundConfirmedZero),
        fees: expenseState(old?.supplierFeesMinor, old?.feesConfirmedZero),
        map: row.mapPackMinor !== null && row.mapPackMinor > 0 ? { state: 'explicit_sku', minor: row.mapPackMinor, basis: 'pack' } : { state: 'unknown' },
        evidence: source, note: 'Supplier file reconciliation. Existing prices and unresolved expenses retained; requalification required.',
      }, actor);
      const shippingId = await ctx.db.insert('catSourceObservations', {
        supplierId: cv.supplierId, variantId: cv._id, supplierSku: row.sku, field: 'shipping_evidence',
        extractedValue: stableStringify({ raw: row.cartons, normalized: cartons, previousCartons: oldCartons, sourceStatus: row.status, rawMapPackMinor: row.mapPackMinor }),
        sourceFile: source, observedAt: a.sourceObservedAt, contentHash: scope, verifier: actor.email, confidence: 'confirmed', createdAt: now,
      });
      for (const carton of oldCartons) await ctx.db.delete(carton._id);
      for (const carton of cartons) await ctx.db.insert('catCartons', { ...carton, variantId: cv._id, sourceObservationId: shippingId, createdAt: now });
      await ctx.db.insert('catSourceObservations', {
        supplierId: cv.supplierId, variantId: cv._id, supplierSku: row.sku, field: 'supplier_inventory_on_hand',
        extractedValue: stableStringify({ CA_QTY: row.caOnHand, FL_QTY: row.flOnHand, kind: 'on_hand', unitBasis: 'unknown', availableToSellConfirmed: false }),
        sourceFile: `ZUO_Daily_Inventory.csv; SHA256 ${a.inventorySha256}`, observedAt: a.inventoryObservedAt,
        contentHash: scope, verifier: actor.email, confidence: 'confirmed', createdAt: now,
      });
      await openHold(ctx, cv._id, 'STOCK_UNVERIFIED', 'On-hand source recorded; quantity basis and available-to-sell treatment still require confirmation.', actor.email);
      if (oldCartons.map(c => c.supplierMethod).join() !== cartons.map(c => c.supplierMethod).join())
        await openHold(ctx, cv._id, 'METHOD_CHANGED', 'Supplier shipping method changed; review current routing.', actor.email);
      if (row.status === 'DISC') await ctx.db.patch(cv._id, { availability: 'discontinued', updatedAt: now });
      else await applySupplierAvailability(ctx, cv._id, false);
      await audit(ctx, { actor: actor.email, action: 'supplier.source_reconciled', entityTable: 'catVariants', entityId: cv._id,
        before: { costRevisionId: old?._id ?? null }, after: { costRevisionId: costId, shippingId, status: row.status },
        reason: source, requestId: key });
      await ctx.db.insert('sysIdempotencyKeys', { key, scope, resultRef: costId, createdAt: now });
      results.push({ sku: row.sku, status: 'applied' as const });
    }
    return { dryRun: a.dryRun, results };
  },
});

/** Restore the approved packet allowance lost by the original staged migration.
 * Never changes prices, carrier methods, stock, commission eligibility or publication. */
export const restoreStagedAllowances = indexedInternalMutation({
  args: { dryRun: v.boolean(), rows: v.array(v.object({ variantId: v.id('catVariants'),
    expectedSizeClass: v.string(), sourceSha256: v.string() })) },
  handler: async (ctx, a) => {
    if (!a.rows.length || a.rows.length > 20 || new Set(a.rows.map(r => r.variantId)).size !== a.rows.length)
      throw new CommerceError('INVALID_INPUT', 'Choose 1–20 distinct variants');
    const assumptions = await activeConfig<PricingAssumptions>(ctx, 'pricingAssumptions', 'zuo-pricing-assumptions');
    const results = [];
    for (const row of a.rows) {
      const cv = await ctx.db.get(row.variantId);
      const product = cv ? await ctx.db.get(cv.productId) : null;
      const source = product?.zuoStaging;
      if (!cv || !product || product.provider !== 'zuo' || !source || source.sku !== cv.supplierSku
        || source.pack !== cv.piecesPerPack || source.unitsPerSellUnit !== cv.piecesPerPack
        || !/^[a-f0-9]{64}$/.test(row.sourceSha256) || await evidenceDigest(source.sourceEvidence) !== row.sourceSha256)
        throw new CommerceError('INVALID_INPUT', 'Preserved source identity changed');
      const allowance = stagedAllowanceClass(JSON.parse(source.sourceEvidence));
      if (!allowance || assumptions.value.allowanceBySize[allowance.sizeClass] !== allowance.allowanceMinor)
        throw new CommerceError('INVALID_INPUT', 'Packet allowance does not match approved pricing assumptions');
      const current = cv.sizeClass ?? 'UNKNOWN';
      const already = current === allowance.sizeClass;
      if (!already && (current !== 'UNKNOWN' || current !== row.expectedSizeClass))
        throw new CommerceError('INVALID_INPUT', 'Existing reviewed allowance must not be overwritten');
      if (!a.dryRun && !already) {
        await ctx.db.patch(cv._id, { sizeClass: allowance.sizeClass, updatedAt: Date.now() });
        await openHold(ctx, cv._id, 'MANUAL', 'Restored packet delivery allowance; requalify economics before publication', 'system:staged-allowance-reconciliation');
        await audit(ctx, { actor: 'system:staged-allowance-reconciliation', action: 'pricing.restore_allowance',
          entityTable: 'catVariants', entityId: cv._id, before: current, after: allowance,
          reason: `Preserved source SHA-256 ${row.sourceSha256}; pricing assumptions v${assumptions.version}` });
      }
      results.push({ variantId: cv._id, sku: cv.supplierSku, ...allowance, status: already ? 'already_restored' : a.dryRun ? 'ready' : 'restored' });
    }
    return { results };
  },
});
