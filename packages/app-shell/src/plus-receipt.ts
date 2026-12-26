/**
 * What the phone leaves for the Windows app in the person's Google account (docs/PLUS.md):
 * Google Play's signed receipt, or a pretend one from a beta. Both arrive as untrusted text.
 */

const PACKAGE = 'com.azublaze.questline';
const PRODUCT = 'questline_plus_lifetime';
/** How Google's billing library marks a purchase that is not paid yet. */
const PENDING = 4;

const HOUR_MS = 3_600_000;
/** A pretend purchase can be made by anyone, so it opens a beta for one day only. */
export const TEST_MS = 24 * HOUR_MS;

function parse(text: string): Record<string, unknown> | null {
  try {
    const v: unknown = JSON.parse(text);
    return typeof v === 'object' && v !== null && !Array.isArray(v)
      ? (v as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function bytes(base64: string): Uint8Array<ArrayBuffer> | null {
  try {
    return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

/** Whether Google Play signed this receipt for Questline Plus. Needs no connection. */
export async function isGenuine(receipt: string, licenseKey: string): Promise<boolean> {
  const envelope = parse(receipt);
  const data = envelope?.['data'];
  const signature =
    typeof envelope?.['signature'] === 'string' ? bytes(envelope['signature']) : null;
  const spki = licenseKey ? bytes(licenseKey) : null;
  if (typeof data !== 'string' || !signature || !spki) return false;
  // Play signs purchases with SHA-1; there is no other choice.
  const algorithm = { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-1' };
  const key = await crypto.subtle.importKey('spki', spki, algorithm, false, ['verify']);
  const signed = await crypto.subtle.verify(
    algorithm.name,
    key,
    signature,
    new TextEncoder().encode(data),
  );
  // Gift codes have no order number, so its absence means nothing.
  const purchase = signed ? parse(data) : null;
  return (
    purchase?.['packageName'] === PACKAGE &&
    purchase['productId'] === PRODUCT &&
    purchase['purchaseState'] !== PENDING
  );
}

export const testReceipt = (nowUtc: number): string =>
  JSON.stringify({ test: true, madeUtc: nowUtc });

/** When a pretend purchase stops working on the PC; null for anything else. */
export function testEnds(receipt: string, nowUtc: number): number | null {
  const v = parse(receipt);
  const made = v?.['madeUtc'];
  if (v?.['test'] !== true || !Number.isSafeInteger(made)) return null;
  // The phone's clock may be a little ahead, but a far date would last for years.
  return (made as number) > nowUtc + HOUR_MS ? null : (made as number) + TEST_MS;
}
