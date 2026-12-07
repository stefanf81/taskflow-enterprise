import type { SegmentOption } from '../../core/ui/segmented-control';

/** The tab that shows the whole menu. */
export const ALL_CATEGORIES = 'all';

/**
 * The seeded categories (V5), in the order the menu has always shown them, with their tab
 * labels. They are also the tabs while the catalog has not answered (and in the prerendered
 * page), so the row does not change once it does.
 */
const KNOWN_CATEGORIES: readonly SegmentOption<string>[] = [
  { value: 'hair', label: 'Hair' },
  { value: 'beard', label: 'Beards' },
  { value: 'combo', label: 'Combos' },
];

/**
 * The key a service's category is filtered by. The owner types the category as free text, so
 * "Hair " and "hair" are the same tab.
 */
export function categoryKey(category: string): string {
  return category.trim().toLowerCase();
}

/**
 * The category tabs for a catalog: All, then the seeded categories the catalog uses (in their
 * usual order), then any other category in the order the catalog lists it, labelled as the
 * owner typed it. An empty catalog (still loading, failed, prerendering) gets the seeded tabs.
 */
export function categoryOptions(
  services: readonly { category: string }[],
): readonly SegmentOption<string>[] {
  const all = { value: ALL_CATEGORIES, label: 'All' };
  if (services.length === 0) return [all, ...KNOWN_CATEGORIES];

  const used = new Map<string, string>();
  for (const { category } of services) {
    const key = categoryKey(category);
    if (key && key !== ALL_CATEGORIES && !used.has(key)) used.set(key, category.trim());
  }
  const known = KNOWN_CATEGORIES.filter((option) => used.has(option.value));
  const others = [...used]
    .filter(([key]) => !known.some((option) => option.value === key))
    .map(([value, typed]) => ({ value, label: typed.charAt(0).toUpperCase() + typed.slice(1) }));
  return [all, ...known, ...others];
}
