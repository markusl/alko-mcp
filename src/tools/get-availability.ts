import { z } from 'zod';
import { getAlkoScraper } from '../services/scraper.js';
import { getFirestoreService } from '../services/firestore.js';
import { ensureData } from '../services/data-sync.js';
import { logger } from '../utils/logger.js';
import type { AvailabilityResult } from '../types/index.js';

/**
 * Get availability tool schema
 */
export const getAvailabilitySchema = z.object({
  productId: z.string().describe('The Alko product ID (e.g., "906458")'),
  city: z.string().optional().describe('Filter by city name (e.g., "Helsinki", "Tampere")'),
  forceRefresh: z
    .boolean()
    .default(false)
    .describe('Force a fresh scrape instead of using cached data'),
});

export type GetAvailabilityInput = z.infer<typeof getAvailabilitySchema>;

function filterByCity(stores: AvailabilityResult['stores'], city?: string): AvailabilityResult['stores'] {
  if (!city) {
    return stores;
  }
  const cityLower = city.toLowerCase().trim();
  return stores.filter(
    (s) =>
      s.city?.toLowerCase() === cityLower ||
      s.storeName.toLowerCase().includes(cityLower)
  );
}

/**
 * Get store availability for a product
 */
export async function getAvailability(input: GetAvailabilityInput): Promise<AvailabilityResult | null> {
  // Ensure seed data is loaded if Firestore is empty
  await ensureData();

  logger.info('Getting availability', { productId: input.productId, city: input.city });

  const scraper = getAlkoScraper();
  const firestore = getFirestoreService();

  // Get product name for display
  const product = await firestore.getProduct(input.productId);

  if (!input.forceRefresh) {
    // Try to get cached data first
    const cached = await scraper.getCachedAvailability(input.productId);
    if (cached) {
      return {
        ...cached,
        stores: filterByCity(cached.stores, input.city),
      };
    }
  }

  // Fetch fresh data
  try {
    const result = await scraper.getProductAvailability(
      input.productId,
      product?.name
    );

    return {
      ...result,
      stores: filterByCity(result.stores, input.city),
    };
  } catch (error) {
    logger.error('Failed to get availability', { error });

    // Return cached data if available (still honoring city filter)
    const cached = await scraper.getCachedAvailability(input.productId);
    if (cached) {
      logger.info('Returning stale cached availability');
      return {
        ...cached,
        stores: filterByCity(cached.stores, input.city),
      };
    }

    return null;
  }
}

