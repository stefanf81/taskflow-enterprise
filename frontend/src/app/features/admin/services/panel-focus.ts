import { DOCUMENT, Injector, afterNextRender, inject } from '@angular/core';

/**
 * Focus for a form or question that opens away from the button that asked for it, as the calendar's
 * booking panel does it: {@link moveTo} it on open, so a keyboard or screen-reader user learns it is
 * there, and {@link restore} on close, which takes the focused control away.
 */
export interface PanelFocus {
  /** Focuses the element with `id` once it is rendered, and remembers the control used before. */
  moveTo(id: string): void;
  /** Back to the remembered control, or to `fallbackId` when that is gone too. */
  restore(fallbackId: string): void;
}

/** Call in an injection context. */
export function injectPanelFocus(): PanelFocus {
  const document = inject(DOCUMENT);
  const injector = inject(Injector);
  let opener: Element | null = null;
  return {
    moveTo(id) {
      opener = document.activeElement;
      afterNextRender(() => document.getElementById(id)?.focus(), { injector });
    },
    restore(fallbackId) {
      afterNextRender(
        () => {
          const active = document.activeElement;
          if (active && active !== document.body) return; // focus is somewhere on purpose
          const back = opener !== document.body && opener?.isConnected ? opener : null;
          (back instanceof HTMLElement ? back : document.getElementById(fallbackId))?.focus();
        },
        { injector },
      );
    },
  };
}
