/** Pure geometry for the window-level notice stack. */
export interface NoticeRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

export interface NoticeGeometryInput {
  viewportWidth: number;
  viewportHeight: number;
  gap?: number;
  topbar?: NoticeRect | undefined;
  directBanner?: NoticeRect | undefined;
  updateBanner?: NoticeRect | undefined;
  hud?: NoticeRect | undefined;
  panel?: NoticeRect | undefined;
  rightBar?: NoticeRect | undefined;
  composer?: NoticeRect | undefined;
}

export interface NoticeGeometry {
  top: number;
  right: number;
  width: number;
  maxHeight: number;
}

/** Keep the stack below the HUD and above the composer, beside any side panel or right bar. */
export function noticeGeometry(input: NoticeGeometryInput): NoticeGeometry {
  const gap = input.gap ?? 16;
  const sidePanel = input.panel !== undefined && input.viewportWidth >= 1024;
  const horizontalObstacle = sidePanel ? input.panel : input.rightBar;
  const right = horizontalObstacle === undefined
    ? gap
    : Math.max(gap, input.viewportWidth - horizontalObstacle.left + gap);
  const width = Math.max(0, Math.min(360, input.viewportWidth - right - gap));
  const topbarBottom = Math.max(
    gap,
    44,
    input.topbar?.bottom ?? 0,
    input.directBanner?.bottom ?? 0,
    input.updateBanner?.bottom ?? 0,
  );
  const hudBottom = input.hud?.bottom ?? 0;
  const top = Math.max(topbarBottom + gap, hudBottom + gap);
  let bottom = input.viewportHeight - gap;
  if (input.composer !== undefined) bottom = Math.min(bottom, input.composer.top - gap);
  if (input.panel !== undefined && !sidePanel) bottom = Math.min(bottom, input.panel.top - gap);
  return { top, right, width, maxHeight: Math.max(0, bottom - top) };
}

export function rectsIntersect(a: NoticeRect, b: NoticeRect): boolean {
  return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
}
