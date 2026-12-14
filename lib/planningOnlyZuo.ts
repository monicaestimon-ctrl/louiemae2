/** Out-of-stock Zuo listing with no in-stock options: variants remain selectable for delivery planning only. */
export function isPlanningOnlyZuo(
  product:
    | {
        fulfillmentProvider?: string;
        inStock?: boolean;
        variants?: { inStock?: boolean }[];
      }
    | null
    | undefined
): boolean {
  return Boolean(
    product?.fulfillmentProvider === 'zuo' &&
      !product.inStock &&
      product.variants?.length &&
      !product.variants.some((option) => option.inStock)
  );
}
