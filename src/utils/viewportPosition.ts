export type FloatingPlacement = 'top' | 'bottom';
export type FloatingAlign = 'left' | 'center' | 'right';

export interface ViewportPositionInput {
  anchorRect: DOMRect;
  floatingWidth: number;
  floatingHeight: number;
  preferredPlacement?: FloatingPlacement;
  align?: FloatingAlign;
  offset?: number;
  margin?: number;
}

export interface ViewportPositionResult {
  top: number;
  left: number;
  maxHeight: number;
  placement: FloatingPlacement;
}

/**
 * Computes fixed-viewport coordinates for a dropdown or tooltip so it stays
 * fully inside the visible viewport, flipping vertically (top <-> bottom)
 * and shifting horizontally/vertically whenever it would overflow any edge.
 */
export function computeViewportClampedPosition({
  anchorRect,
  floatingWidth,
  floatingHeight,
  preferredPlacement = 'bottom',
  align = 'left',
  offset = 8,
  margin = 12,
}: ViewportPositionInput): ViewportPositionResult {
  const viewportWidth =
    typeof document !== 'undefined' && document.documentElement.clientWidth > 0
      ? document.documentElement.clientWidth
      : window.innerWidth;
  const viewportHeight =
    typeof document !== 'undefined' && document.documentElement.clientHeight > 0
      ? document.documentElement.clientHeight
      : window.innerHeight;

  const maxHeight = Math.max(120, viewportHeight - margin * 2);
  const effectiveHeight = Math.min(floatingHeight, maxHeight);
  const effectiveWidth = Math.min(floatingWidth, Math.max(0, viewportWidth - margin * 2));

  const spaceAbove = anchorRect.top - margin - offset;
  const spaceBelow = viewportHeight - anchorRect.bottom - margin - offset;

  let placement: FloatingPlacement = preferredPlacement;
  if (preferredPlacement === 'top') {
    if (effectiveHeight > spaceAbove && spaceBelow > spaceAbove) {
      placement = 'bottom';
    }
  } else if (effectiveHeight > spaceBelow && spaceAbove > spaceBelow) {
    placement = 'top';
  }

  let rawTop =
    placement === 'top'
      ? anchorRect.top - offset - effectiveHeight
      : anchorRect.bottom + offset;

  const maxTop = Math.max(margin, viewportHeight - margin - effectiveHeight);
  const top = Math.round(Math.min(Math.max(margin, rawTop), maxTop));

  let rawLeft: number;
  if (align === 'right') {
    rawLeft = anchorRect.right - effectiveWidth;
  } else if (align === 'center') {
    rawLeft = anchorRect.left + anchorRect.width / 2 - effectiveWidth / 2;
  } else {
    rawLeft = anchorRect.left;
  }

  const maxLeft = Math.max(margin, viewportWidth - margin - effectiveWidth);
  const left = Math.round(Math.min(Math.max(margin, rawLeft), maxLeft));

  return {
    top,
    left,
    maxHeight: Math.round(maxHeight),
    placement,
  };
}
