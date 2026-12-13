import { z } from 'zod';
import { getFirestoreService } from '../services/firestore.js';
import { getAlkoScraper } from '../services/scraper.js';
import { ensureData } from '../services/data-sync.js';
import { logger } from '../utils/logger.js';
import type { Store } from '../types/index.js';

/**
 * List stores tool schema
 */
export const listStoresSchema = z.object({
  city: z.string().optional().describe('Filter by city name (e.g., "Helsinki", "Tampere")'),
  includePickupPoints: z
    .boolean()
    .optional()
    .default(false)
    .describe('If true, also include Alko pickup points (noutopisteet, ~97 locations) fetched live from Alko API'),
  limit: z.number().min(1).max(200).default(50).describe('Maximum number of stores to return'),
});

export type ListStoresInput = z.infer<typeof listStoresSchema>;

/**
 * List Alko stores (and optionally pickup points)
 */
export async function listStores(input: ListStoresInput): Promise<Store[]> {
  logger.info('Listing stores', {
    city: input.city,
    includePickupPoints: input.includePickupPoints,
    limit: input.limit,
  });

  if (input.includePickupPoints) {
    const scraper = getAlkoScraper();
    let stores = await scraper.fetchStores({ includePickupPoints: true, persist: false });

    if (input.city) {
      const cityLower = input.city.toLowerCase();
      stores = stores.filter((s) => s.city.toLowerCase() === cityLower);
    }

    stores = [...stores].sort((a, b) => a.name.localeCompare(b.name, 'fi'));
    return stores.slice(0, input.limit);
  }

  // Standard Firestore store list
  await ensureData();
  const firestore = getFirestoreService();
  return firestore.listStores(input.city, input.limit);
}
