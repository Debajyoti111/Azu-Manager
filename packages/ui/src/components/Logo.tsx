/**
 * The app icon as it stands beside the name. It is a picture, not a live SVG: drawing the
 * gradients on every start crashed Android's software renderer.
 */
export function Logo() {
  return <span className="azu-logo" aria-hidden="true" />;
}
