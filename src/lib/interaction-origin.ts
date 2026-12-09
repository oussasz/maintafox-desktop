/**
 * Where the last click or Enter / Space came from, so a dialog can grow out of the control that
 * opened it. Purely visual: nothing reads this but the dialog's opening animation.
 *
 * The listeners are installed once, the first time a dialog is imported, in the capture phase so
 * they run before any handler can open the dialog.
 */
interface Origin {
  x: number;
  y: number;
  at: number;
}

let last: Origin | null = null;
let installed = false;

/** Controls whose own centre is the origin (a row or a card uses the pointer position instead). */
const CONTROL = 'button, a[href], [role="button"], [role="menuitem"], [role="tab"]';

function install(): void {
  if (installed || typeof document === "undefined") return;
  installed = true;
  document.addEventListener(
    "pointerdown",
    (event) => {
      const control = event.target instanceof Element ? event.target.closest(CONTROL) : null;
      if (control) {
        const box = control.getBoundingClientRect();
        last = { x: box.left + box.width / 2, y: box.top + box.height / 2, at: performance.now() };
      } else {
        last = { x: event.clientX, y: event.clientY, at: performance.now() };
      }
    },
    true,
  );
  document.addEventListener(
    "keydown",
    (event) => {
      if (event.key !== "Enter" && event.key !== " ") return;
      const el = document.activeElement;
      if (!el || el === document.body) return;
      const box = el.getBoundingClientRect();
      last = { x: box.left + box.width / 2, y: box.top + box.height / 2, at: performance.now() };
    },
    true,
  );
}

install();

/** How far a dialog's opening starts from its resting place; 0 when it was not opened by a click. */
const FRESH_MS = 900;
const PULL = 0.25;
const MAX_PX = 64;

export function dialogOriginOffset(): { x: number; y: number } {
  if (!last || performance.now() - last.at > FRESH_MS) return { x: 0, y: 0 };
  const clamp = (v: number) => Math.max(-MAX_PX, Math.min(MAX_PX, v));
  return {
    x: clamp((last.x - window.innerWidth / 2) * PULL),
    y: clamp((last.y - window.innerHeight / 2) * PULL),
  };
}
