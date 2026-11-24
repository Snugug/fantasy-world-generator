export interface CanvasElementImageLike {
  readonly width: number;
  readonly height: number;
  close(): void;
}

export interface CanvasPaintEventLike extends Event {
  readonly changedElements?: readonly Element[];
}

export type CanvasPaintEvent = CanvasPaintEventLike;

export interface UpdateElementGeometryOptions {
  canvasTransform?: DOMMatrix;
  preserveHitTestOrder?: boolean;
}

export interface HtmlInCanvasElement extends HTMLCanvasElement {
  content?: string;
  onpaint?: ((event: CanvasPaintEventLike) => void) | null;
  requestPaint?: () => void;
  captureElementImage?: (element: Element) => CanvasElementImageLike;
  updateElementGeometry?: (element: Element, options?: UpdateElementGeometryOptions) => void;
  clearElementGeometry?: (element: Element) => void;
}

/** Returns true when the browser exposes the HTML-in-Canvas `content` drawable prototype API. */
export function supportsHtmlInCanvas(): boolean {
  return (
    typeof HTMLCanvasElement !== 'undefined' &&
    Boolean(HTMLCanvasElement.prototype) &&
    'content' in HTMLCanvasElement.prototype
  );
}
