import { z } from 'zod';
import { getFirestoreService } from '../services/firestore.js';
import { getCacheService } from '../services/cache.js';
import { getAlkoScraper } from '../services/scraper.js';
import { ensureData } from '../services/data-sync.js';
import { logger } from '../utils/logger.js';
import type { Product, ProductSearchFilters, ProductSearchOptions, ProductSearchResult } from '../types/index.js';

/**
 * Search products tool schema
 */
export const searchProductsSchema = z.object({
  query: z.string().optional().describe('Text search query for product name, producer, or description'),
  storeId: z
    .string()
    .optional()
    .describe('Filter to products currently in stock at a specific Alko store ID (e.g., "2102" for Helsinki Arkadia). Uses live Alko store inventory API.'),
  type: z.string().optional().describe('Product type (e.g., "punaviinit", "oluet", "viskit")'),
  country: z.string().optional().describe('Country of origin (e.g., "Ranska", "Italia", "Suomi")'),
  region: z.string().optional().describe('Region within country (e.g., "Bordeaux", "Toscana")'),
  minPrice: z.number().optional().describe('Minimum price in EUR'),
  maxPrice: z.number().optional().describe('Maximum price in EUR'),
  minAlcohol: z.number().optional().describe('Minimum alcohol percentage'),
  maxAlcohol: z.number().optional().describe('Maximum alcohol percentage'),
  assortment: z
    .enum(['vakiovalikoima', 'tilausvalikoima', 'erikoiserä', 'kausituote'])
    .optional()
    .describe('Assortment type: vakiovalikoima (in stores), tilausvalikoima (order only)'),
  specialGroup: z.string().optional().describe('Special group (e.g., "Luomu", "Vegaaneille soveltuva tuote")'),
  beerType: z.string().optional().describe('Beer type for beer products (e.g., "ipa", "lager", "stout & porter")'),
  isNew: z.boolean().optional().describe('Filter for new products only'),
  isOrganic: z.boolean().optional().describe('Filter for organic products only'),
  isVegan: z.boolean().optional().describe('Filter for vegan-suitable products only'),
  minSmokiness: z.number().min(0).max(4).optional().describe('Minimum smokiness level (0-4, for whiskeys: 0=ei savuinen, 4=voimakkaan savuinen)'),
  maxSmokiness: z.number().min(0).max(4).optional().describe('Maximum smokiness level (0-4, for whiskeys: 0=ei savuinen, 4=voimakkaan savuinen)'),
  sortBy: z
    .enum(['price', 'name', 'alcohol', 'pricePerLiter'])
    .default('name')
    .describe('Field to sort by'),
  sortOrder: z.enum(['asc', 'desc']).default('asc').describe('Sort order'),
  limit: z.number().min(1).max(100).default(20).describe('Maximum number of results to return'),
  offset: z.number().min(0).default(0).describe('Number of results to skip for pagination'),
});

export type SearchProductsInput = z.infer<typeof searchProductsSchema>;

/**
 * Filter, sort, and paginate products fetched from live store-scoped search API
 */
function filterAndPaginateStoreProducts(
  products: Product[],
  filters: ProductSearchFilters,
  options: ProductSearchOptions
): ProductSearchResult {
  const { sortBy = 'name', sortOrder = 'asc', limit = 20, offset = 0 } = options;
  let filtered = products;

  if (filters.type) {
    const typeLower = filters.type.toLowerCase();
    filtered = filtered.filter((p) => p.type.toLowerCase() === typeLower);
  }
  if (filters.country) {
    const countryLower = filters.country.toLowerCase();
    filtered = filtered.filter((p) => p.country.toLowerCase() === countryLower);
  }
  if (filters.region) {
    const regionLower = filters.region.toLowerCase();
    filtered = filtered.filter((p) => p.region?.toLowerCase().includes(regionLower));
  }
  if (filters.assortment) {
    filtered = filtered.filter((p) => p.assortment === filters.assortment);
  }
  if (filters.beerType) {
    const beerLower = filters.beerType.toLowerCase();
    filtered = filtered.filter((p) => p.beerType?.toLowerCase() === beerLower);
  }
  if (filters.isNew !== undefined) {
    filtered = filtered.filter((p) => p.isNew === filters.isNew);
  }
  if (filters.minPrice !== undefined) {
    filtered = filtered.filter((p) => p.price >= filters.minPrice!);
  }
  if (filters.maxPrice !== undefined) {
    filtered = filtered.filter((p) => p.price <= filters.maxPrice!);
  }
  if (filters.minAlcohol !== undefined) {
    filtered = filtered.filter((p) => p.alcoholPercentage >= filters.minAlcohol!);
  }
  if (filters.maxAlcohol !== undefined) {
    filtered = filtered.filter((p) => p.alcoholPercentage <= filters.maxAlcohol!);
  }
  if (filters.specialGroup) {
    const sgLower = filters.specialGroup.toLowerCase();
    filtered = filtered.filter(
      (p) =>
        p.specialGroup?.toLowerCase().includes(sgLower) ||
        p.certificates?.some((c) => c.toLowerCase().includes(sgLower))
    );
  }
  if (filters.isOrganic) {
    filtered = filtered.filter(
      (p) =>
        p.specialGroup?.toLowerCase().includes('luomu') ||
        p.certificates?.some((c) => c.toLowerCase().includes('luomu'))
    );
  }
  if (filters.isVegan) {
    filtered = filtered.filter(
      (p) =>
        p.specialGroup?.toLowerCase().includes('vegaaneille') ||
        p.certificates?.some((c) => c.toLowerCase().includes('vegaaneille'))
    );
  }

  // Sort if no text query (when query is set, preserve Alko search relevance ordering)
  if (!filters.query) {
    const sortFieldMap: Record<NonNullable<ProductSearchOptions['sortBy']>, keyof Product> = {
      name: 'name',
      price: 'price',
      alcohol: 'alcoholPercentage',
      pricePerLiter: 'pricePerLiter',
    };
    const sortField = sortFieldMap[sortBy] || 'name';
    const dir = sortOrder === 'desc' ? -1 : 1;
    filtered = [...filtered].sort((a, b) => {
      const av = a[sortField];
      const bv = b[sortField];
      if (typeof av === 'number' && typeof bv === 'number') {
        return (av - bv) * dir;
      }
      return String(av ?? '').localeCompare(String(bv ?? ''), 'fi') * dir;
    });
  }

  const total = filtered.length;
  const paginated = filtered.slice(offset, offset + limit);
  return {
    products: paginated,
    total,
    limit,
    offset,
    hasMore: total > offset + limit,
  };
}

/**
 * Search products in the Alko catalog (or live in-stock inventory for a specific storeId)
 */
export async function searchProducts(input: SearchProductsInput) {
  logger.info('Searching products', { input });

  const cache = getCacheService();

  // Build filters (keep isOrganic and isVegan independent so both can be combined)
  const filters: ProductSearchFilters = {
    query: input.query,
    storeId: input.storeId,
    type: input.type,
    country: input.country,
    region: input.region,
    minPrice: input.minPrice,
    maxPrice: input.maxPrice,
    minAlcohol: input.minAlcohol,
    maxAlcohol: input.maxAlcohol,
    assortment: input.assortment,
    specialGroup: input.specialGroup,
    beerType: input.beerType,
    isNew: input.isNew,
    isOrganic: input.isOrganic,
    isVegan: input.isVegan,
    minSmokiness: input.minSmokiness as 0 | 1 | 2 | 3 | 4 | undefined,
    maxSmokiness: input.maxSmokiness as 0 | 1 | 2 | 3 | 4 | undefined,
  };

  // Build options
  const options: ProductSearchOptions = {
    sortBy: input.sortBy,
    sortOrder: input.sortOrder,
    limit: input.limit,
    offset: input.offset,
  };

  // Check cache first
  const cacheKey = { ...filters, ...options };
  const cached = cache.getSearchResults(cacheKey);
  if (cached) {
    logger.debug('Cache hit for search');
    return {
      ...cached,
      products: [...cached.products],
      fromCache: true,
    };
  }

  // Live store-scoped search path (uses Alko's /api/search/product storeId filter)
  if (input.storeId) {
    const scraper = getAlkoScraper();
    const hasPostFilters = Boolean(
      input.type ||
      input.country ||
      input.region ||
      input.minPrice !== undefined ||
      input.maxPrice !== undefined ||
      input.minAlcohol !== undefined ||
      input.maxAlcohol !== undefined ||
      input.assortment ||
      input.specialGroup ||
      input.beerType ||
      input.isNew !== undefined ||
      input.isOrganic ||
      input.isVegan
    );
    const fetchTop = hasPostFilters ? 500 : Math.min((input.offset || 0) + (input.limit || 20) + 20, 500);
    const liveResult = await scraper.searchStoreProducts({
      storeId: input.storeId,
      query: input.query,
      limit: fetchTop,
    });

    const result = filterAndPaginateStoreProducts(liveResult.products, filters, options);
    // If no client-side filters narrowed the result, preserve exact total from API
    if (!hasPostFilters && liveResult.total > result.total) {
      result.total = liveResult.total;
      result.hasMore = liveResult.total > (options.offset || 0) + (options.limit || 20);
    }

    cache.setSearchResults(cacheKey, result);
    logger.info('Store-scoped search completed', {
      storeId: input.storeId,
      found: result.products.length,
      total: result.total,
    });

    return {
      ...result,
      storeId: input.storeId,
      fromCache: false,
    };
  }

  // Standard Firestore catalog search path
  await ensureData();
  const firestore = getFirestoreService();
  const result = await firestore.searchProducts(filters, options);

  // Cache the full result (including total and hasMore)
  cache.setSearchResults(cacheKey, result);

  logger.info('Search completed', { found: result.products.length, total: result.total, hasMore: result.hasMore });

  return {
    ...result,
    fromCache: false,
  };
}

