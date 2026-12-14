/** A short tick on check-off (§11.2). Silently absent where vibration is unsupported. */
export function tick(): void {
  if (typeof navigator !== 'undefined' && 'vibrate' in navigator) navigator.vibrate(10);
}
