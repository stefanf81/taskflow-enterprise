import { describe, expect, it } from 'vitest';
import { categoryKey, categoryOptions } from './service-categories';

const values = (services: { category: string }[]) =>
  categoryOptions(services).map((option) => option.value);

describe('categoryOptions', () => {
  it('shows the seeded tabs while the catalog is empty (loading, failed, prerendered)', () => {
    expect(categoryOptions([])).toEqual([
      { value: 'all', label: 'All' },
      { value: 'hair', label: 'Hair' },
      { value: 'beard', label: 'Beards' },
      { value: 'combo', label: 'Combos' },
    ]);
  });

  it('keeps the seeded order whatever order the catalog lists them in', () => {
    expect(values([{ category: 'combo' }, { category: 'beard' }, { category: 'hair' }])).toEqual([
      'all',
      'hair',
      'beard',
      'combo',
    ]);
  });

  it('drops a seeded tab the catalog no longer uses', () => {
    expect(values([{ category: 'hair' }, { category: 'combo' }])).toEqual(['all', 'hair', 'combo']);
  });

  it('adds a category the owner typed, labelled as typed, after the seeded ones', () => {
    expect(
      categoryOptions([{ category: 'kids' }, { category: 'hair' }, { category: 'Color' }]),
    ).toEqual([
      { value: 'all', label: 'All' },
      { value: 'hair', label: 'Hair' },
      { value: 'kids', label: 'Kids' },
      { value: 'color', label: 'Color' },
    ]);
  });

  it('treats case and surrounding spaces as the same category', () => {
    expect(
      values([
        { category: 'hair' },
        { category: ' Hair ' },
        { category: 'KIDS' },
        { category: 'kids' },
      ]),
    ).toEqual(['all', 'hair', 'kids']);
  });

  it('never makes a second All tab', () => {
    expect(values([{ category: 'All' }, { category: 'hair' }])).toEqual(['all', 'hair']);
  });
});

describe('categoryKey', () => {
  it('is case- and whitespace-insensitive', () => {
    expect(categoryKey('  Beard ')).toBe('beard');
  });
});
