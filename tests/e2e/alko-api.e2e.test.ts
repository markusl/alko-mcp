import { describe, it, expect, vi, afterAll } from 'vitest';

// Mock Firestore writes so live E2E tests don't require a local Firestore emulator
vi.mock('../../src/services/firestore.js', () => ({
  getFirestoreService: vi.fn(() => ({
    upsertAvailability: vi.fn().mockResolvedValue(undefined),
    getAvailability: vi.fn().mockResolvedValue([]),
    upsertStores: vi.fn().mockResolvedValue(undefined),
    upsertStore: vi.fn().mockResolvedValue(undefined),
    getVivinoRating: vi.fn().mockResolvedValue(null),
    setVivinoRating: vi.fn().mockResolvedValue(undefined),
  })),
}));

import { AlkoScraper, parseSearchProductToProduct } from '../../src/services/scraper.js';
import { VivinoScraper } from '../../src/services/vivino-scraper.js';
import { validateProducts } from '../../src/utils/excel-parser.js';
import { findFoodSymbol } from '../../src/types/food-symbols.js';

describe('Live E2E: Alko.fi JSON APIs', () => {
  const scraper = new AlkoScraper();

  afterAll(async () => {
    await scraper.close();
  });

  it('fetches real-time store availability via /api/product-api/availability/{id}', async () => {
    const result = await scraper.getProductAvailability('004246', 'Hannibal');

    expect(result.productId).toBe('004246');
    expect(result.fromCache).toBe(false);
    expect(result.stores.length).toBeGreaterThan(50);

    const first = result.stores[0];
    expect(first.storeId).toMatch(/^\d+$/);
    expect(first.storeName).toBeTruthy();
    expect(first.city).toBeTruthy();
    expect(first.quantity).toBeGreaterThan(0);
    expect(['in_stock', 'low_stock']).toContain(first.status);

    // Second call should hit memory cache
    const cached = await scraper.getProductAvailability('004246', 'Hannibal');
    expect(cached.fromCache).toBe(true);
    expect(cached.stores.length).toBe(result.stores.length);
  });

  it('fetches enriched wine details via /api/product-api/products/004246', async () => {
    const details = await scraper.scrapeProductDetails('004246');

    expect(details).not.toBeNull();
    expect(details!.tasteProfile).toBeTruthy();
    expect(details!.usageTips).toBeTruthy();
    expect(details!.ingredients).toBeTruthy();
    expect(details!.foodPairings.length).toBeGreaterThan(0);
    expect(details!.foodPairings).toContain('Seurustelujuoma');
  });

  it('fetches whiskey smokiness scale via /api/product-api/products/133727', async () => {
    const details = await scraper.scrapeProductDetails('133727');

    expect(details).not.toBeNull();
    expect(details!.smokiness).toBe(4);
    expect(details!.smokinessLabel).toContain('savuinen');
  });

  it('fetches certificates & vegan characteristic via /api/product-api/products/125336', async () => {
    const details = await scraper.scrapeProductDetails('125336');

    expect(details).not.toBeNull();
    expect(details!.certificates).toContain('Luomu');
    expect(details!.certificates).toContain('Vegaaneille soveltuva tuote');
  });

  it('fetches all physical Alko stores via /api/stores', async () => {
    const stores = await scraper.scrapeStores();

    expect(stores.length).toBeGreaterThan(300);
    expect(stores.length).toBeLessThan(420); // Excludes pickup points (outletType=2)

    const helsinkiStores = stores.filter((s) => s.city.toLowerCase() === 'helsinki');
    expect(helsinkiStores.length).toBeGreaterThan(15);

    const sample = helsinkiStores[0];
    expect(sample.name).toMatch(/^Alko /);
    expect(sample.postalCode).toMatch(/^\d{5}$/);
    expect(sample.coordinates).not.toBeNull();
    expect(sample.openingHoursToday).toBeTruthy();
    expect(sample.openingHoursTomorrow).toBeTruthy();
  });

  it('searches products by live foodSymbolIds via POST /api/search/product', async () => {
    for (const query of ['seafood', 'mild cheese', 'chocolate', 'buffet', 'berries']) {
      const symbol = findFoodSymbol(query);
      expect(symbol, `Expected food symbol for "${query}"`).not.toBeNull();

      const productIds = await scraper.searchByFoodSymbol(symbol!.symbolId, 10);
      expect(productIds.length, `Expected products for ${symbol!.symbolId}`).toBeGreaterThan(0);
      expect(productIds[0]).toMatch(/^\d+$/);
    }
  });

  it('validates product catalog page from POST /api/search/product', async () => {
    const resp = await fetch('https://www.alko.fi/api/search/product?lang=fi', {
      method: 'POST',
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        Accept: 'application/json',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ skip: 0, top: 50 }),
    });
    expect(resp.ok).toBe(true);
    const data = (await resp.json()) as { '@odata.count': number; value: unknown[] };
    expect(data['@odata.count']).toBeGreaterThan(10000);
    expect(data.value).toHaveLength(50);

    const products = data.value.map((item) => parseSearchProductToProduct(item as never));
    const { valid, invalid } = validateProducts(products);
    expect(invalid).toHaveLength(0);
    expect(valid).toHaveLength(50);
  });
});

describe('Live E2E: Vivino Scraper', () => {
  const vivino = new VivinoScraper();

  afterAll(async () => {
    await vivino.close();
  });

  it('fetches a wine rating from Vivino.com', async () => {
    const result = await vivino.getWineRating('Chateau Margaux');

    if (!result.found && result.error?.includes('human verification')) {
      // Do not bypass anti-bot challenges; report cleanly
      console.warn('Vivino bot verification triggered during E2E run');
      return;
    }

    expect(result.found).toBe(true);
    expect(result.rating).not.toBeNull();
    expect(result.rating!.averageRating).toBeGreaterThanOrEqual(1);
    expect(result.rating!.averageRating).toBeLessThanOrEqual(5);
    expect(result.rating!.ratingsCount).toBeGreaterThan(0);
    expect(result.rating!.vivinoUrl).toContain('vivino.com');
  }, 45000);

  it('rejects non-Vivino URLs (SSRF protection)', async () => {
    const result = await vivino.getRatingByUrl('http://169.254.169.254/latest/meta-data/');
    expect(result.found).toBe(false);
    expect(result.error).toBeTruthy();
  });
});
