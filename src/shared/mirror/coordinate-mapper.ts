export interface MappedDevicePoint {
  readonly xPx: number;
  readonly yPx: number;
  readonly insideViewport: boolean;
  readonly renderRect: {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
  };
}

/**
 * Computes exact sub-pixel Android device coordinates from a pointer/mouse client coordinate,
 * accurately accounting for aspect-ratio letterboxing (`object-fit: contain`), CSS scaling,
 * and portrait/landscape orientation changes.
 */
export function mapClientPointToDevice(
  clientX: number,
  clientY: number,
  containerRect: { readonly left: number; readonly top: number; readonly width: number; readonly height: number },
  deviceWidthPx: number,
  deviceHeightPx: number
): MappedDevicePoint {
  const safeW = Math.max(1, deviceWidthPx);
  const safeH = Math.max(1, deviceHeightPx);
  const containerAspect = containerRect.width / Math.max(1, containerRect.height);
  const deviceAspect = safeW / safeH;

  let renderW = containerRect.width;
  let renderH = containerRect.height;
  let offsetX = 0;
  let offsetY = 0;

  if (containerAspect > deviceAspect) {
    renderH = containerRect.height;
    renderW = renderH * deviceAspect;
    offsetX = (containerRect.width - renderW) / 2;
  } else {
    renderW = containerRect.width;
    renderH = renderW / deviceAspect;
    offsetY = (containerRect.height - renderH) / 2;
  }

  const localX = clientX - (containerRect.left + offsetX);
  const localY = clientY - (containerRect.top + offsetY);
  const insideViewport =
    localX >= 0 && localX <= renderW && localY >= 0 && localY <= renderH;

  const normX = Math.max(0, Math.min(1, localX / Math.max(1, renderW)));
  const normY = Math.max(0, Math.min(1, localY / Math.max(1, renderH)));

  return {
    xPx: Math.round(normX * safeW),
    yPx: Math.round(normY * safeH),
    insideViewport,
    renderRect: {
      left: offsetX,
      top: offsetY,
      width: renderW,
      height: renderH
    }
  };
}

export function mapDevicePointToOverlayCss(
  deviceX: number,
  deviceY: number,
  containerWidth: number,
  containerHeight: number,
  deviceWidthPx: number,
  deviceHeightPx: number
): { readonly cssX: number; readonly cssY: number; readonly scaleX: number; readonly scaleY: number } {
  const mapped = mapClientPointToDevice(
    0,
    0,
    { left: 0, top: 0, width: containerWidth, height: containerHeight },
    deviceWidthPx,
    deviceHeightPx
  );
  const scaleX = mapped.renderRect.width / Math.max(1, deviceWidthPx);
  const scaleY = mapped.renderRect.height / Math.max(1, deviceHeightPx);
  return {
    cssX: mapped.renderRect.left + deviceX * scaleX,
    cssY: mapped.renderRect.top + deviceY * scaleY,
    scaleX,
    scaleY
  };
}

