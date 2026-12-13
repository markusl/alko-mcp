import { Timestamp } from '@google-cloud/firestore';

/**
 * Store opening hours for a single day
 */
export interface OpeningHours {
  day: string;             // Day name or "today"/"tomorrow"
  open: string;            // Opening time "09:00" or "SULJETTU" (closed)
  close: string;           // Closing time "20:00" or ""
  isClosed: boolean;       // True if closed
}

/**
 * Dated store opening hours entry (from Alko /api/stores openHours / openHoursException)
 */
export interface DailyOpeningHours {
  date: string;            // YYYY-MM-DD
  hours: string;           // e.g., "9-20" or "Kiinni"
}

/**
 * Store entity stored in Firestore
 */
export interface Store {
  id: string;              // Store ID from URL (e.g., "2736")
  name: string;            // Store name - "Alko Varkaus"
  city: string;            // City - "Varkaus"
  address: string;         // Full address
  postalCode: string;      // Postal code
  coordinates: {
    lat: number;
    lng: number;
  } | null;
  storeLink: string;       // URL path - "/fi/myymalat-palvelut/2736"
  phone: string | null;    // Phone number
  email: string | null;    // Email address
  openingHoursToday: string | null;    // e.g., "9-20" or "Kiinni"
  openingHoursTomorrow: string | null; // e.g., "9-18" or "Kiinni"
  outletType?: '1' | '2';              // "1" = Alko store, "2" = pickup point
  weeklyHours?: DailyOpeningHours[];   // Next 7-8 days of opening hours
  holidayExceptions?: DailyOpeningHours[]; // Special / holiday opening hours
  accessibility?: string | null;       // e.g., "Esteetön"
  updatedAt: Timestamp;
}

/**
 * Store search filters
 */
export interface StoreSearchFilters {
  city?: string;
  name?: string;
}

/**
 * Store search options
 */
export interface StoreSearchOptions {
  limit?: number;
  offset?: number;
}
