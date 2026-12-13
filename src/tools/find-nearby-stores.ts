import { z } from 'zod';
import { getAlkoScraper } from '../services/scraper.js';
import { isStoreOpenNow } from './get-store-hours.js';
import { logger } from '../utils/logger.js';

/**
 * Find nearby stores tool schema
 */
export const findNearbyStoresSchema = z.object({
  latitude: z.number().min(-90).max(90).describe('User latitude (e.g., 60.1699 for Helsinki center)'),
  longitude: z.number().min(-180).max(180).describe('User longitude (e.g., 24.9384 for Helsinki center)'),
  radiusKm: z
    .number()
    .min(0.5)
    .max(500)
    .default(25)
    .describe('Search radius in kilometers (default 25 km)'),
  openNow: z.boolean().optional().describe('Only return stores currently open in Finnish time'),
  includePickupPoints: z
    .boolean()
    .optional()
    .default(false)
    .describe('Include Alko pickup points (noutopisteet) in addition to physical stores'),
  limit: z.number().min(1).max(50).default(10).describe('Maximum number of nearby stores to return'),
});

export type FindNearbyStoresInput = z.infer<typeof findNearbyStoresSchema>;

/**
 * Calculate great-circle distance between two coordinates in kilometers (Haversine formula).
 * Exported for unit testing.
 */
export function calculateDistanceKm(
  lat1: number,
  lng1: number,
  lat2: number,
  lng2: number
): number {
  const EARTH_RADIUS_KM = 6371;
  const toRad = (deg: number) => (deg * Math.PI) / 180;

  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);

  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) *
    Math.sin(dLng / 2) * Math.sin(dLng / 2);

  const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
  return EARTH_RADIUS_KM * c;
}

/**
 * Find the nearest Alko stores (and optionally pickup points) sorted by distance
 */
export async function findNearbyStores(input: FindNearbyStoresInput) {
  logger.info('Finding nearby Alko stores', { input });

  const scraper = getAlkoScraper();
  const allStores = await scraper.fetchStores({
    includePickupPoints: input.includePickupPoints,
    persist: false,
  });

  const now = new Date();
  const radiusKm = input.radiusKm ?? 25;
  const limit = input.limit ?? 10;

  let nearby = allStores
    .filter((s) => s.coordinates !== null)
    .map((store) => {
      const distanceKm = calculateDistanceKm(
        input.latitude,
        input.longitude,
        store.coordinates!.lat,
        store.coordinates!.lng
      );
      return {
        id: store.id,
        name: store.name,
        city: store.city,
        address: `${store.address}, ${store.postalCode}`,
        distanceKm: Math.round(distanceKm * 100) / 100,
        coordinates: store.coordinates,
        outletType: store.outletType === '2' ? 'pickup_point' : 'store',
        openingHoursToday: store.openingHoursToday,
        openingHoursTomorrow: store.openingHoursTomorrow,
        isOpenNow: isStoreOpenNow(store.openingHoursToday, now),
        accessibility: store.accessibility ?? null,
      };
    })
    .filter((s) => s.distanceKm <= radiusKm);

  if (input.openNow) {
    nearby = nearby.filter((s) => s.isOpenNow);
  }

  nearby.sort((a, b) => a.distanceKm - b.distanceKm);

  const results = nearby.slice(0, limit);
  const currentTime = now.toLocaleTimeString('fi-FI', {
    timeZone: 'Europe/Helsinki',
    hour: '2-digit',
    minute: '2-digit',
  });

  return {
    stores: results,
    totalWithinRadius: nearby.length,
    radiusKm,
    currentTime,
  };
}
