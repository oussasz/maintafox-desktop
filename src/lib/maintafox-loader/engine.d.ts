export type MaintafoxLoaderVariant = "color" | "white";

export interface MaintafoxLoaderOptions {
  variant?: MaintafoxLoaderVariant;
  /** Accessible name of the canvas (default "Maintafox"). */
  label?: string;
  /** Pixel size used until the canvas is laid out. */
  size?: number;
  /** Draw one frame at this time (seconds) and stop: the static, reduced-motion rendering. */
  time?: number;
}

export interface MaintafoxLoaderHandle {
  destroy: () => void;
}

export function mount(el: HTMLElement, options?: MaintafoxLoaderOptions): MaintafoxLoaderHandle;
export function render(
  ctx: CanvasRenderingContext2D,
  px: number,
  t: number,
  options: MaintafoxLoaderOptions,
): void;
