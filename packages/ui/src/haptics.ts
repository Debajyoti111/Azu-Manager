/** A pattern for the reward moments. */
export function buzz(pattern: readonly number[]): void {
  if (typeof navigator !== 'undefined' && 'vibrate' in navigator) navigator.vibrate([...pattern]);
}

/** A short tick on check-off (§11.2). Silently absent where vibration is unsupported. */
export function tick(): void {
  if (typeof navigator !== 'undefined' && 'vibrate' in navigator) navigator.vibrate(10);
}
