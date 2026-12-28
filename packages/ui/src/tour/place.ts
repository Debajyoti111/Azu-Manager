export interface Box {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface Size {
  readonly width: number;
  readonly height: number;
}

export type Side = 'below' | 'above' | 'right' | 'left';

export interface Place {
  /** Which side of the target the popup is on. */
  readonly side: Side;
  /** False when it had to cover part of the target. */
  readonly fits: boolean;
  readonly left: number;
  readonly top: number;
  /** Where along the popup's edge its arrow sits, in line with the target's middle. */
  readonly arrow: number;
}

/** Room for the arrow between the target and the popup. */
const GAP = 18;
/** Kept free along the screen's edges. */
const EDGE = 12;
/** The arrow stays this far from the popup's corners. */
const CORNER = 20;

const clamp = (n: number, low: number, high: number) => Math.max(low, Math.min(n, high));

/**
 * Where a popup goes so that it points at `target` without covering it. Wide screens keep their
 * tabs in a sidebar, so there the sides are tried first. When it fits nowhere it takes the
 * larger of above and below and stays on the screen.
 */
export function placeBeside(target: Box, popup: Size, screen: Size): Place {
  const right = target.left + target.width;
  const bottom = target.top + target.height;
  const room: Record<Side, number> = {
    below: screen.height - bottom - GAP - EDGE - popup.height,
    above: target.top - GAP - EDGE - popup.height,
    right: screen.width - right - GAP - EDGE - popup.width,
    left: target.left - GAP - EDGE - popup.width,
  };
  const order: readonly Side[] =
    screen.width >= 600 ? ['right', 'left', 'below', 'above'] : ['below', 'above'];
  const side =
    order.find((s) => room[s] >= 0) ?? (room.below >= room.above ? 'below' : ('above' as const));
  const fits = room[side] >= 0;
  const middle = { x: target.left + target.width / 2, y: target.top + target.height / 2 };
  const maxLeft = Math.max(EDGE, screen.width - EDGE - popup.width);
  const maxTop = Math.max(EDGE, screen.height - EDGE - popup.height);
  if (side === 'below' || side === 'above') {
    const left = clamp(middle.x - popup.width / 2, EDGE, maxLeft);
    const top = side === 'below' ? bottom + GAP : target.top - GAP - popup.height;
    return {
      side,
      fits,
      left,
      top: clamp(top, EDGE, maxTop),
      arrow: clamp(middle.x - left, CORNER, popup.width - CORNER),
    };
  }
  const top = clamp(middle.y - popup.height / 2, EDGE, maxTop);
  return {
    side,
    fits,
    left: side === 'right' ? right + GAP : target.left - GAP - popup.width,
    top,
    arrow: clamp(middle.y - top, CORNER, popup.height - CORNER),
  };
}
