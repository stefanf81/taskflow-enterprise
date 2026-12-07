import { Component, output } from '@angular/core';
import { crownIcon } from '../../../core/ui/icons/crown';
import { scissorsIcon } from '../../../core/ui/icons/scissors';
import { sparklesIcon } from '../../../core/ui/icons/sparkles';
import { windIcon } from '../../../core/ui/icons/wind';
import { Icon } from '../../../core/ui/icon';

/** The catalog service a lookbook card books. */
export interface LookbookStyle {
  serviceId: number;
  serviceName: string;
  category: string;
}

/**
 * Standalone Lookbook Showcase component.
 *
 * Displays signature style cards that users can click to auto-select
 * a treatment package. This component is designed for @defer lazy-loading
 * since it sits below the hero section and is non-critical for FCP.
 *
 * Each card names the catalog service it books by the id and name the seed migration
 * (V5__create_service_catalog.sql) gave it. The owner can rename or replace services, so the
 * wizard matches the id first, then the name in any case, and otherwise offers the card's
 * category (`BookingStore.selectLookbookStyle`).
 */
@Component({
  selector: 'app-lookbook',
  imports: [Icon],
  template: `
    <section class="card p-8 mb-16">
      <h2 class="text-center text-lg font-extrabold text-zinc-100 uppercase tracking-wider mb-2">
        <app-icon [icon]="icons.scissors" /> Signature Lookbook
      </h2>
      <p class="text-center text-xs text-zinc-500 font-light max-w-md mx-auto mb-8">
        Browse our trending style collections. Click any look below to automatically load the
        treatment package directly into your guided assistant wizard!
      </p>

      <!-- A snap-scrolling strip on a phone (four stacked cards pushed the booking wizard ~900 px
           further down), a grid from sm. -->
      <div
        class="-mx-8 px-8 pb-2 flex gap-4 overflow-x-auto snap-x snap-mandatory sm:mx-0 sm:px-0 sm:pb-0 sm:grid sm:grid-cols-2 lg:grid-cols-4 sm:gap-6 sm:overflow-visible"
      >
        <!-- Style 1 -->
        <button
          type="button"
          (click)="selectStyle(1, 'Classic Haircut', 'hair')"
          class="group shrink-0 w-[78%] snap-center sm:w-full p-6 rounded-2xl border border-white/5 bg-zinc-900/50 hover:bg-accent/10 hover:border-accent/30 hover:shadow-[0_0_15px_var(--shade-accent-glow-card)] cursor-pointer text-center transition-all duration-300"
        >
          <span class="text-3xl block mb-3"><app-icon [icon]="icons.scissors" /></span>
          <span
            class="block font-extrabold text-sm text-zinc-100 mb-1 group-hover:text-accent transition-colors"
          >
            Executive Pompadour
          </span>
          <span
            class="inline-block bg-white/10 text-zinc-400 text-xs font-bold px-2.5 py-0.5 rounded-full uppercase tracking-wider mb-3"
            >Classic Crop</span
          >
          <span class="block text-xs text-zinc-500 font-light leading-relaxed">
            Tailored scissor cut with razor-sharp contours and structural clay molding.
          </span>
        </button>

        <!-- Style 2 -->
        <button
          type="button"
          (click)="selectStyle(2, 'Modern Skin Fade', 'hair')"
          class="group shrink-0 w-[78%] snap-center sm:w-full p-6 rounded-2xl border border-white/5 bg-zinc-900/50 hover:bg-accent/10 hover:border-accent/30 hover:shadow-[0_0_15px_var(--shade-accent-glow-card)] cursor-pointer text-center transition-all duration-300"
        >
          <span class="text-3xl block mb-3"><app-icon [icon]="icons.wind" /></span>
          <span
            class="block font-extrabold text-sm text-zinc-100 mb-1 group-hover:text-accent transition-colors"
          >
            Midnight Skin Fade
          </span>
          <span
            class="inline-block bg-white/10 text-zinc-400 text-xs font-bold px-2.5 py-0.5 rounded-full uppercase tracking-wider mb-3"
            >Textured Crop</span
          >
          <span class="block text-xs text-zinc-500 font-light leading-relaxed">
            Zero-blended razor taper fade with deep textured fringes and extreme clay volume.
          </span>
        </button>

        <!-- Style 3 -->
        <button
          type="button"
          (click)="selectStyle(3, 'Beard Trim & Shave', 'beard')"
          class="group shrink-0 w-[78%] snap-center sm:w-full p-6 rounded-2xl border border-white/5 bg-zinc-900/50 hover:bg-accent/10 hover:border-accent/30 hover:shadow-[0_0_15px_var(--shade-accent-glow-card)] cursor-pointer text-center transition-all duration-300"
        >
          <span class="text-3xl block mb-3"><app-icon [icon]="icons.sparkles" /></span>
          <span
            class="block font-extrabold text-sm text-zinc-100 mb-1 group-hover:text-accent transition-colors"
          >
            Bespoke Beard Sculpt
          </span>
          <span
            class="inline-block bg-white/10 text-zinc-400 text-xs font-bold px-2.5 py-0.5 rounded-full uppercase tracking-wider mb-3"
            >Beard Design</span
          >
          <span class="block text-xs text-zinc-500 font-light leading-relaxed">
            Custom jawline alignment, trimmer blending, oil massage, and hot towel shave.
          </span>
        </button>

        <!-- Style 4 -->
        <button
          type="button"
          (click)="selectStyle(5, 'The Executive Package', 'combo')"
          class="group shrink-0 w-[78%] snap-center sm:w-full p-6 rounded-2xl border border-white/5 bg-zinc-900/50 hover:bg-accent/10 hover:border-accent/30 hover:shadow-[0_0_15px_var(--shade-accent-glow-card)] cursor-pointer text-center transition-all duration-300"
        >
          <span class="text-3xl block mb-3"><app-icon [icon]="icons.crown" /></span>
          <span
            class="block font-extrabold text-sm text-zinc-100 mb-1 group-hover:text-accent transition-colors"
          >
            Royal Executive
          </span>
          <span
            class="inline-block bg-white/10 text-zinc-400 text-xs font-bold px-2.5 py-0.5 rounded-full uppercase tracking-wider mb-3"
            >Combo Elite</span
          >
          <span class="block text-xs text-zinc-500 font-light leading-relaxed">
            Signature cut, beard sculpting, steam towels, essential oil head rub, and mask.
          </span>
        </button>
      </div>
    </section>
  `,
})
export class LookbookComponent {
  protected readonly icons = {
    crown: crownIcon,
    scissors: scissorsIcon,
    sparkles: sparklesIcon,
    wind: windIcon,
  };
  /** Emitted when a user clicks a lookbook style card. */
  readonly styleSelected = output<LookbookStyle>();

  protected selectStyle(serviceId: number, serviceName: string, category: string): void {
    this.styleSelected.emit({ serviceId, serviceName, category });
  }
}
