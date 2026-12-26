/**
 * What the phone leaves for the Windows app in the person's Google account (docs/PLUS.md):
 * Google Play's signed receipt, or a pretend one from the Experimental build. Both arrive as
 * untrusted text.
 */

const PACKAGE = 'com.azublaze.questline';
const PRODUCT = 'questline_plus_lifetime';
/** How Google's billing library marks a purchase that is not paid yet. */
const PENDING = 4;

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

/** What a pretend purchase leaves. Counted only where Plus is previewed, never where it is real. */
export const TEST_RECEIPT = JSON.stringify({ test: true });

export const isTest = (receipt: string): boolean => parse(receipt)?.['test'] === true;
