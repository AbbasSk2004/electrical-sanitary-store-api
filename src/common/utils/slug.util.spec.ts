import { generateUniqueSlug, slugify } from './slug.util';

describe('slugify', () => {
  it('builds a readable slug from a product name', () => {
    expect(slugify('Schneider 16A Single Pole Circuit Breaker')).toBe(
      'schneider-16a-single-pole-circuit-breaker',
    );
  });

  it('collapses punctuation, symbols and repeated separators', () => {
    // Note `²` decomposes to `2` under NFKD, so `2.5mm²` becomes `2-5mm2` — the
    // digit is preserved rather than dropped, which keeps the slug meaningful.
    expect(slugify('Cable 2.5mm² — 100m Roll')).toBe('cable-2-5mm2-100m-roll');
    expect(slugify('PPR Pipe 20mm (4m)')).toBe('ppr-pipe-20mm-4m');
    expect(slugify('  spaced   out  ')).toBe('spaced-out');
  });

  it('folds Latin diacritics so accented names stay readable', () => {
    expect(slugify('Câble Électrique')).toBe('cable-electrique');
  });

  it('preserves non-Latin scripts instead of collapsing to nothing', () => {
    // This shop will enter Arabic names. Dropping them would produce an empty slug
    // and every Arabic product would collide on the same fallback.
    const slug = slugify('مفتاح 16 أمبير');
    expect(slug.length).toBeGreaterThan(0);
    expect(slug).toContain('16');
  });

  it('returns an empty string when there is nothing to slugify', () => {
    expect(slugify('---')).toBe('');
    expect(slugify('   ')).toBe('');
  });

  it('bounds the length so the unique index cannot overflow', () => {
    const slug = slugify('x'.repeat(500));
    expect(slug.length).toBeLessThanOrEqual(180);
  });
});

describe('generateUniqueSlug', () => {
  it('uses the plain slug when it is free', async () => {
    const slug = await generateUniqueSlug('Circuit Breaker', () => Promise.resolve(false));
    expect(slug).toBe('circuit-breaker');
  });

  it('appends a suffix when the slug is taken', async () => {
    const taken = new Set(['cable']);
    const slug = await generateUniqueSlug('Cable', (candidate) =>
      Promise.resolve(taken.has(candidate)),
    );
    expect(slug).toBe('cable-2');
  });

  it('keeps incrementing past several collisions', async () => {
    const taken = new Set(['cable', 'cable-2', 'cable-3']);
    const slug = await generateUniqueSlug('Cable', (candidate) =>
      Promise.resolve(taken.has(candidate)),
    );
    expect(slug).toBe('cable-4');
  });

  it('falls back to the supplied default for an unsluggable name', async () => {
    const slug = await generateUniqueSlug('###', () => Promise.resolve(false), 'product');
    expect(slug).toBe('product');
  });

  it('never returns a slug that the caller reported as taken', async () => {
    const taken = new Set<string>();
    // Simulate a database that already holds every suffix up to a point.
    for (let i = 1; i <= 12; i += 1) {
      taken.add(i === 1 ? 'tool' : `tool-${i}`);
    }

    const slug = await generateUniqueSlug('Tool', (candidate) =>
      Promise.resolve(taken.has(candidate)),
    );
    expect(taken.has(slug)).toBe(false);
  });
});
