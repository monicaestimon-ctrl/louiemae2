// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parse } from 'parse5';
import { sendOrderConfirmation, sendShippingNotification, sendOrderSplitNotification } from './emails';

const { send } = vi.hoisted(() => ({ send: vi.fn() }));
vi.mock('resend', () => ({ Resend: class { emails = { send }; } }));
const attack = '<img src=x onerror="alert(1)"><a href="https://evil.example">pay</a>';
function elements(html: string) {
  const rows: { tagName: string; attrs: { name: string; value: string }[] }[] = [];
  const walk = (node: any) => {
    if (node.tagName) rows.push({ tagName: node.tagName, attrs: node.attrs });
    for (const child of node.childNodes ?? []) walk(child);
  };
  walk(parse(html));
  return rows;
}
beforeEach(() => {
  vi.stubEnv('RESEND_API_KEY', 'test-only-not-a-provider-key');
  send.mockReset().mockResolvedValue({ data: { id: 'fixture' }, error: null });
});
afterEach(() => vi.unstubAllEnvs());

describe('transactional email HTML boundaries', () => {
  it('renders order and address input as text, never injected markup', async () => {
    await (sendOrderConfirmation as any)._handler({}, {
      customerEmail: 'fixture@example.com', customerName: attack, orderId: attack,
      items: [{ name: attack, quantity: 1, price: 10 }], subtotal: 10, shipping: 2, total: 12,
      shippingAddress: { line1: attack, line2: attack, city: attack, state: attack, postalCode: attack, country: attack },
    });
    const html = send.mock.calls[0][0].html;
    expect(elements(html).filter(n => ['img', 'a', 'script'].includes(n.tagName))).toEqual([]);
    expect(html).toContain('&lt;img');
    expect(html).toContain('withlove@louiemae.com');
    expect(html).not.toContain('hello@louiemae.com');
  });

  it('preserves a valid tracking URL while escaping shipment text and attributes', async () => {
    const url = 'https://carrier.example/track?id=123&note="quoted"';
    await (sendShippingNotification as any)._handler({}, {
      customerEmail: 'fixture@example.com', customerName: attack, orderId: attack,
      trackingNumber: attack, carrier: attack, estimatedDelivery: attack, trackingUrl: url,
    });
    const html = send.mock.calls[0][0].html;
    expect(html).toContain('withlove@louiemae.com');
    expect(html).not.toContain('hello@louiemae.com');
    const nodes = elements(html);
    expect(nodes.filter(n => n.tagName === 'img')).toHaveLength(0);
    const links = nodes.filter(n => n.tagName === 'a');
    expect(links).toHaveLength(1);
    expect(links[0].attrs.find(a => a.name === 'href')?.value).toBe(new URL(url).href);
    expect(links[0].attrs.some(a => a.name.startsWith('on'))).toBe(false);
  });

  it.each(['javascript:alert(1)', 'data:text/html,hello', '/relative', 'https://user:pass@carrier.example/', '', 'N/A', 'www.17track.net/123', '//carrier.example/123'])('sends shipping details without an unsafe tracking link: %s', async trackingUrl => {
    const result = await (sendShippingNotification as any)._handler({}, {
      customerEmail: 'fixture@example.com', orderId: 'order', trackingNumber: attack, carrier: 'Carrier', trackingUrl,
    });
    expect(result.success).toBe(true);
    expect(send).toHaveBeenCalledTimes(1);
    const html = send.mock.calls[0][0].html;
    expect(elements(html).filter(n => ['a', 'img', 'script'].includes(n.tagName))).toEqual([]);
    expect(html).toContain('&lt;img');
    expect(html).toContain('Carrier');
  });

  it('escapes the original order reference in split notifications too', async () => {
    await (sendOrderSplitNotification as any)._handler({}, {
      customerEmail: 'fixture@example.com', customerName: attack, orderId: attack, splitOrderIds: [attack],
    });
    const html = send.mock.calls[0][0].html;
    expect(elements(html).filter(n => ['img', 'a'].includes(n.tagName))).toEqual([]);
    expect(html).toContain('withlove@louiemae.com');
    expect(html).not.toContain('hello@louiemae.com');
  });
});
