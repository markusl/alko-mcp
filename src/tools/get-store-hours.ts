import { z } from 'zod';
import { Timestamp } from '@google-cloud/firestore';
import { getFirestoreService } from '../services/firestore.js';
import { getDataSyncService, ensureData } from '../services/data-sync.js';
import { formatHelsinkiDate, getAlkoScraper } from '../services/scraper.js';
import { logger } from '../utils/logger.js';
import type { Store, DailyOpeningHours } from '../types/index.js';

/**
 * Get store hours tool schema
 */
export const getStoreHoursSchema = z.object({
  storeId: z.string().optional().describe('Specific store ID to get hours for'),
  storeName: z.string().optional().describe('Search by store name (partial match, e.g., "Kamppi" or "Helsinki Arkadia")'),
  city: z.string().optional().describe('Filter by city name (e.g., "Helsinki", "Tampere")'),
  openNow: z.boolean().optional().describe('Filter to only show stores currently open'),
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, 'Date must be in YYYY-MM-DD format')
    .optional()
    .describe('Look up opening hours for a specific date (YYYY-MM-DD) within the upcoming week or holiday schedule'),
  includeWeekly: z
    .boolean()
    .optional()
    .default(false)
    .describe('Include full 7-8 day weekly opening hours and holiday exceptions for each store'),
  limit: z.number().min(1).max(100).default(20).describe('Maximum number of stores to return'),
});

export type GetStoreHoursInput = z.infer<typeof getStoreHoursSchema>;

/**
 * Get current hour (0-23) in Europe/Helsinki timezone
 */
function getHelsinkiHour(now: Date = new Date()): number {
  const hourStr = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Helsinki',
    hour: '2-digit',
    hour12: false,
  }).format(now);
  const hour = parseInt(hourStr, 10);
  return hour === 24 ? 0 : hour;
}

/**
 * Check if a store is currently open based on opening hours in Finnish time (Europe/Helsinki).
 * Handles both ASCII hyphen ("9-20") and Unicode en-dash ("9–20"),
 * as well as closed markers ("SULJETTU" and "Kiinni").
 */
export function isStoreOpenNow(openingHours: string | null, now: Date = new Date()): boolean {
  if (!openingHours) {
    return false;
  }

  const normalized = openingHours.trim().toLowerCase();
  if (!normalized || normalized === 'suljettu' || normalized === 'kiinni') {
    return false;
  }

  const match = openingHours.match(/(\d{1,2})\s*[-–—]\s*(\d{1,2})/);
  if (!match) {
    return false;
  }

  const openHour = parseInt(match[1], 10);
  const closeHour = parseInt(match[2], 10);
  const currentHour = getHelsinkiHour(now);

  return currentHour >= openHour && currentHour < closeHour;
}

/**
 * Check if a store's data is stale (not updated today in Europe/Helsinki timezone).
 * Opening hours are only valid for the day they were fetched.
 */
export function isStoreDataStale(store: Store, now: Date = new Date()): boolean {
  if (!store.updatedAt) {
    return true;
  }

  const updatedDate = store.updatedAt instanceof Timestamp
    ? store.updatedAt.toDate()
    : new Date(store.updatedAt as unknown as string);

  return formatHelsinkiDate(updatedDate) !== formatHelsinkiDate(now);
}

/**
 * Look up opening hours for a specific YYYY-MM-DD date from holiday exceptions or weekly schedule
 */
function lookupHoursForDate(store: Store, dateStr: string): string | null {
  const exception = store.holidayExceptions?.find((h) => h.date === dateStr);
  if (exception) return exception.hours;
  const scheduled = store.weeklyHours?.find((h) => h.date === dateStr);
  if (scheduled) return scheduled.hours;
  return null;
}

/**
 * Get store opening hours
 */
export async function getStoreHours(input: GetStoreHoursInput): Promise<{
  stores: Array<{
    id: string;
    name: string;
    city: string;
    address: string;
    openingHoursToday: string | null;
    openingHoursTomorrow: string | null;
    isOpenNow: boolean;
    hoursForDate?: string | null;
    weeklyHours?: DailyOpeningHours[];
    holidayExceptions?: DailyOpeningHours[];
    accessibility?: string | null;
  }>;
  requestedDate?: string;
  currentTime: string;
  dataAsOf: string | null;
  refreshed: boolean;
  refreshError: string | null;
}> {
  // Ensure seed data is loaded if Firestore is empty
  await ensureData();

  logger.info('Getting store hours', { input });

  const firestore = getFirestoreService();
  const MAX_STORES_FETCH = 500; // Finland has ~360 Alko stores

  let stores: Store[];

  if (input.storeId) {
    const store = await firestore.getStore(input.storeId);
    stores = store ? [store] : [];
  } else {
    stores = await firestore.listStores(input.city, MAX_STORES_FETCH);
  }

  // Filter by store name if provided
  if (input.storeName) {
    const searchTerm = input.storeName.toLowerCase();
    stores = stores.filter((s) => s.name.toLowerCase().includes(searchTerm));
  }

  // Check if store data is stale and auto-refresh if needed
  const hasStaleData = stores.length > 0 && stores.some((s) => isStoreDataStale(s));
  let refreshed = false;
  let refreshError: string | null = null;

  if (hasStaleData) {
    logger.info('Store data is stale, refreshing from Alko.fi...');
    try {
      const dataSync = getDataSyncService();
      const syncResult = await dataSync.syncStores();

      if (syncResult && syncResult.success === false) {
        const msg = syncResult.errors?.join('; ') || 'Store sync returned unsuccessful status';
        throw new Error(msg);
      }

      refreshed = true;

      // Re-fetch stores after refresh
      if (input.storeId) {
        const store = await firestore.getStore(input.storeId);
        stores = store ? [store] : [];
      } else {
        stores = await firestore.listStores(input.city, MAX_STORES_FETCH);
      }

      // Re-apply name filter
      if (input.storeName) {
        const searchTerm = input.storeName.toLowerCase();
        stores = stores.filter((s) => s.name.toLowerCase().includes(searchTerm));
      }

      logger.info('Store data refreshed successfully');
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : 'Unknown error';
      logger.error('Failed to refresh store data', { error });
      refreshError = `Failed to refresh store data: ${errorMessage}. Opening hours may be outdated.`;
    }
  }

  // If weekly hours or a specific future date was requested, enrich any stores missing weeklyHours from live /api/stores
  const wantsWeekly = Boolean(input.includeWeekly || input.date);
  if (wantsWeekly && stores.length > 0 && stores.some((s) => !s.weeklyHours || s.weeklyHours.length === 0)) {
    try {
      const scraper = getAlkoScraper();
      const liveStores = await scraper.fetchStores({ includePickupPoints: false, persist: false });
      const liveById = new Map(liveStores.map((s) => [s.id, s]));
      stores = stores.map((s) => liveById.get(s.id) || s);
    } catch (error) {
      logger.warn('Failed to enrich stores with weekly hours from /api/stores', { error });
    }
  }

  const now = new Date();
  const isDataStale = stores.length > 0 && stores.some((s) => isStoreDataStale(s, now));

  // Get the oldest update timestamp for dataAsOf (in Helsinki date)
  let dataAsOf: string | null = null;
  if (stores.length > 0) {
    const oldestUpdate = stores.reduce((oldest, store) => {
      if (!store.updatedAt) return oldest;
      const storeDate = store.updatedAt instanceof Timestamp
        ? store.updatedAt.toDate()
        : new Date(store.updatedAt as unknown as string);
      if (!oldest || storeDate < oldest) return storeDate;
      return oldest;
    }, null as Date | null);

    if (oldestUpdate) {
      dataAsOf = formatHelsinkiDate(oldestUpdate);
    }
  }

  // Map to result format with isOpenNow (and optional date / weekly / holiday schedules)
  let results = stores.map((store) => {
    const storeIsStale = isStoreDataStale(store, now);
    const entry: {
      id: string;
      name: string;
      city: string;
      address: string;
      openingHoursToday: string | null;
      openingHoursTomorrow: string | null;
      isOpenNow: boolean;
      hoursForDate?: string | null;
      weeklyHours?: DailyOpeningHours[];
      holidayExceptions?: DailyOpeningHours[];
      accessibility?: string | null;
    } = {
      id: store.id,
      name: store.name,
      city: store.city,
      address: `${store.address}, ${store.postalCode}`,
      openingHoursToday: storeIsStale ? null : store.openingHoursToday,
      openingHoursTomorrow: storeIsStale ? null : store.openingHoursTomorrow,
      isOpenNow: storeIsStale ? false : isStoreOpenNow(store.openingHoursToday, now),
    };

    if (input.date) {
      entry.hoursForDate = lookupHoursForDate(store, input.date);
    }
    if (input.includeWeekly) {
      if (store.weeklyHours) entry.weeklyHours = store.weeklyHours;
      if (store.holidayExceptions) entry.holidayExceptions = store.holidayExceptions;
      if (store.accessibility) entry.accessibility = store.accessibility;
    }

    return entry;
  });

  if (input.openNow) {
    results = results.filter((s) => s.isOpenNow);
  }

  results = results.slice(0, input.limit);

  const currentTime = now.toLocaleTimeString('fi-FI', {
    timeZone: 'Europe/Helsinki',
    hour: '2-digit',
    minute: '2-digit',
  });

  logger.info('Store hours retrieved', {
    found: results.length,
    openNow: results.filter((s) => s.isOpenNow).length,
    staleData: isDataStale,
    refreshed,
  });

  return {
    stores: results,
    ...(input.date ? { requestedDate: input.date } : {}),
    currentTime,
    dataAsOf,
    refreshed,
    refreshError,
  };
}
