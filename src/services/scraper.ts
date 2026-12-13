import { LRUCache } from 'lru-cache';
import { Timestamp } from '@google-cloud/firestore';
import { config } from '../config.js';
import { logger } from '../utils/logger.js';
import { RateLimiter, ExponentialBackoff } from '../utils/rate-limiter.js';
import { getFoodSymbolName } from '../types/food-symbols.js';
import type {
  Product,
  Store,
  DailyOpeningHours,
  StoreAvailability,
  WebshopAvailability,
  AvailabilityResult,
  AlkoRecipe,
  RecipeContentType,
  RecipeSearchResult,
} from '../types/index.js';
import { getFirestoreService } from './firestore.js';

const ALKO_BASE_URL = 'https://www.alko.fi';
const ALKO_API_HEADERS: Record<string, string> = {
  'User-Agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  Accept: 'application/json',
  'Accept-Language': 'fi-FI,fi;q=0.9,en;q=0.8',
};

/**
 * Enriched product data fetched from Alko's product API
 */
export interface EnrichedProductData {
  tasteProfile: string | null;
  usageTips: string | null;
  servingSuggestion: string | null;
  foodPairings: string[];
  certificates: string[];
  ingredients: string | null;
  smokiness: number | null;
  smokinessLabel: string | null;
}

/**
 * Response item from Alko's availability API:
 * GET /api/product-api/availability/{productId}
 */
export interface AvailabilityApiResponse {
  id: string;           // Store ID (e.g., "2224")
  count: number;        // Exact stock quantity
  storeName: string;    // Store name (e.g., "Mynämäki")
  outletType: string;   // "1" = store, "2" = pickup point
  address: string;      // Street address
  latitude: number;
  longitude: number;
  openHours: Array<{ hours: string; date: string }>;
  city: string;
  postalCode: string;
  open: boolean;        // Whether store is currently open
}

/**
 * Response from Alko's product detail API:
 * GET /api/product-api/products/{productId}
 */
export interface ProductApiResponse {
  status?: number;
  data?: {
    productId?: string;
    name?: string;
    adjectives?: string[];
    marketingUsage?: string | null;
    marketingUsp?: string | null;
    additionalInfo?: string | null;
    ingredients?: string | null;
    ingredientsList?: string | null;
    classifications?: Array<{
      type?: string;
      symbolId?: string;
      searchParams?: { foodSymbolId?: string };
    }>;
    certificates?: {
      cultivation?: boolean;
      production?: boolean;
      ethical?: boolean;
      organic?: boolean;
    };
    communicationCertificates?: Array<{
      type?: string;
      id?: string;
      names?: Array<{ name?: string; id?: string }>;
    }>;
    packageCertificates?: Array<{ name?: string } | string>;
    characteristics?: Array<{
      type?: string;
      symbolId?: string;
    }>;
    scales?: Array<{
      title?: string;
      value?: number;
      label?: string;
      numOfItems?: number;
    }>;
  };
}

/**
 * Response item from Alko's stores API:
 * GET /api/stores?limit=500&skip=0
 */
export interface StoreApiItem {
  id: string;
  name: string;
  address: string;
  postalCode: string;
  postOffice?: string;
  city: string;
  openDays?: string[];
  openHours?: Array<{ hours: string; date: string }>;
  openHoursException?: Array<{ hours: string; date: string }>;
  outletType: string; // "1" = Alko store, "2" = pickup point
  latitude?: number;
  longitude?: number;
  unobstructured?: string;
  open?: boolean;
}

export interface StoresApiResponse {
  data: StoreApiItem[];
  totalAmount: number;
}

/**
 * Response from Alko's webshop availability API:
 * GET /api/intershop/availability/webshop/{id1}:{id2}:...
 */
export interface WebshopAvailabilityApiElement {
  sku?: string;
  buyable?: boolean;
  inStore?: boolean;
  estimatedAvailabilityAmount?: number;
  estimatedAvailabilityDate?: string | null;
  hasSupplierStock?: boolean;
  availabilityColor?: string | null;
}

export interface WebshopAvailabilityApiResponse {
  success?: boolean;
  elements?: WebshopAvailabilityApiElement[];
}

/**
 * Response item from Alko's content search API (recipes & articles):
 * POST /api/content-search
 */
export interface ContentSearchApiItem {
  id?: string;
  contentType?: string;
  locale?: string;
  title?: string;
  slugId?: string;
  fullSlugPath?: string;
  introductionTextHtml?: string | null;
  ingredientsTextHtml?: string | null;
  mainText?: string | null;
  teaserText?: string | null;
  tags?: string[];
  filterDrinkType?: string[];
  filterDrink?: string[];
  filterDrinkSeason?: string[];
  filterDrinkUsage?: string[];
  filterDiet?: string[];
  filterFoodSymbol?: string[];
  filterDishType?: string[];
  filterSeason?: string[];
  preparationTime?: {
    activeTimeToCook?: number | null;
    passiveTimeToCook?: number | null;
    time?: number | null;
  } | null;
  mainImage?: {
    contentfulUrl?: string | null;
    cloudinaryUrl?: string | null;
  } | null;
}

export interface ContentSearchApiResponse {
  '@odata.count'?: number;
  value?: ContentSearchApiItem[];
}

/**
 * Response item from Alko's product search API:
 * POST /api/search/product?lang=fi
 */
export interface SearchProductApiItem {
  id: string;
  name: string;
  producer?: string | null;
  price?: number | null;
  volume?: number | null;
  abv?: number | null;
  taste?: string | null;
  additionalInfo?: string | null;
  countryName?: string | null;
  productGroupName?: string[];
  tasteStyleName?: string[];
  tasteStyleRtdName?: string[];
  beerStyleName?: string[];
  certificateClass?: string[];
  grapes?: string[];
  packageSizes?: string[];
  packageTypes?: string[];
  closures?: string[];
  selectionTypes?: string[];
  foodSymbolId?: string[];
  onlineAvailabilityDatetimeTs?: number | null;
}

export interface SearchProductApiResponse {
  '@odata.count'?: number;
  value?: SearchProductApiItem[];
}

/**
 * Extract the human-readable 3rd segment from Alko pipe-delimited facet strings
 * e.g. "packageSizeId|packageSize_0x75|0,75 l" -> "0,75 l"
 */
function extractPipeLabel(raw: string | undefined): string | null {
  if (!raw) return null;
  const parts = raw.split('|');
  const label = (parts.length >= 3 ? parts[2] : parts[parts.length - 1]).trim();
  return label || null;
}

/**
 * Format a Date as YYYY-MM-DD in Europe/Helsinki timezone
 */
export function formatHelsinkiDate(date: Date): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Europe/Helsinki',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const year = parts.find((p) => p.type === 'year')?.value || '1970';
  const month = parts.find((p) => p.type === 'month')?.value || '01';
  const day = parts.find((p) => p.type === 'day')?.value || '01';
  return `${year}-${month}-${day}`;
}

/**
 * Normalize opening hours string from Alko API (en-dash -> ASCII hyphen, trim)
 */
export function normalizeOpeningHours(hours: string | null | undefined): string | null {
  if (!hours) return null;
  const trimmed = hours.trim();
  if (!trimmed) return null;
  return trimmed.replace(/[\u2013\u2014]/g, '-');
}

/**
 * Parse the availability API response into StoreAvailability entities.
 * Exported for testing.
 */
export function parseAvailabilityApiResponse(
  productId: string,
  apiData: AvailabilityApiResponse[]
): StoreAvailability[] {
  if (!Array.isArray(apiData)) {
    return [];
  }

  return apiData
    .filter((item) => item.count > 0)
    .map((item) => {
      const quantity = item.count;
      return {
        id: `${productId}_${item.id}`,
        productId,
        storeId: item.id,
        storeName: item.storeName,
        city: item.city || undefined,
        storeLink: `/fi/myymalat-palvelut/${item.id}`,
        quantity,
        status: (quantity > 5 ? 'in_stock' : quantity > 0 ? 'low_stock' : 'out_of_stock') as StoreAvailability['status'],
        lastUpdated: '',
        checkedAt: Timestamp.now(),
      };
    });
}

/**
 * Parse Alko's product detail API response into EnrichedProductData.
 * Exported for testing.
 */
export function parseProductApiResponse(apiResponse: ProductApiResponse | null): EnrichedProductData | null {
  const data = apiResponse?.data;
  if (!data) {
    return null;
  }

  const tasteProfile =
    Array.isArray(data.adjectives) && data.adjectives.length > 0
      ? data.adjectives.join(', ')
      : null;

  const usageTips = data.marketingUsage?.trim() || null;

  // Map food pairing classifications to Finnish display names
  const foodPairings: string[] = [];
  const seenPairings = new Set<string>();
  for (const cls of data.classifications || []) {
    const symbolId = cls.symbolId || cls.searchParams?.foodSymbolId;
    if (symbolId) {
      const label = getFoodSymbolName(symbolId);
      if (label && !seenPairings.has(label)) {
        seenPairings.add(label);
        foodPairings.push(label);
      }
    }
  }

  // Collect certificates and dietary characteristics
  const certificates: string[] = [];
  const seenCerts = new Set<string>();
  const addCert = (label: string | null | undefined) => {
    const trimmed = label?.trim();
    if (trimmed && !seenCerts.has(trimmed)) {
      seenCerts.add(trimmed);
      certificates.push(trimmed);
    }
  };

  for (const comm of data.communicationCertificates || []) {
    for (const entry of comm.names || []) {
      addCert(entry.name);
    }
  }

  for (const char of data.characteristics || []) {
    if (char.type === 'vegan' || char.symbolId === 'certificate_005') {
      addCert('Vegaaneille soveltuva tuote');
    } else if (char.type === 'gluten-free' || char.symbolId === 'certificate_006') {
      addCert('Gluteeniton');
    } else if (char.type === 'biodynamic' || char.symbolId === 'certificate_002') {
      addCert('Biodynaaminen');
    } else if (char.type === 'natural' || char.symbolId === 'certificate_008') {
      addCert('Alkuviini');
    }
  }

  if (data.certificates?.organic) addCert('Luomu');
  if (data.certificates?.cultivation) addCert('Viljely');
  if (data.certificates?.production) addCert('Tuotanto');
  if (data.certificates?.ethical) addCert('Työolot');

  for (const pkgCert of data.packageCertificates || []) {
    if (typeof pkgCert === 'string') {
      addCert(pkgCert);
    } else {
      addCert(pkgCert?.name);
    }
  }

  const ingredients =
    data.ingredientsList?.trim() || data.ingredients?.trim() || null;

  // Whiskey smokiness scale (Savuisuus, value 0-4)
  let smokiness: number | null = null;
  let smokinessLabel: string | null = null;
  const smokinessScale = (data.scales || []).find(
    (s) => s.title?.toLowerCase() === 'savuisuus'
  );
  if (smokinessScale && typeof smokinessScale.value === 'number') {
    smokiness = Math.max(0, Math.min(4, Math.round(smokinessScale.value)));
    smokinessLabel = smokinessScale.label?.trim() || null;
  }

  return {
    tasteProfile,
    usageTips,
    servingSuggestion: null,
    foodPairings,
    certificates,
    ingredients,
    smokiness,
    smokinessLabel,
  };
}

/**
 * Parse Alko's webshop availability API response into a Map<productId, WebshopAvailability>.
 * Exported for testing.
 */
export function parseWebshopAvailabilityResponse(
  apiResponse: WebshopAvailabilityApiResponse | null | undefined
): Map<string, WebshopAvailability> {
  const map = new Map<string, WebshopAvailability>();
  if (!apiResponse || !Array.isArray(apiResponse.elements)) {
    return map;
  }

  for (const el of apiResponse.elements) {
    if (!el.sku) continue;
    map.set(el.sku, {
      buyable: Boolean(el.buyable),
      inStore: Boolean(el.inStore),
      estimatedAvailabilityAmount:
        typeof el.estimatedAvailabilityAmount === 'number' ? el.estimatedAvailabilityAmount : 0,
      estimatedAvailabilityDate: el.estimatedAvailabilityDate || null,
      hasSupplierStock: Boolean(el.hasSupplierStock),
      availabilityColor: el.availabilityColor || null,
    });
  }

  return map;
}

/**
 * Strip HTML tags and decode common entities to clean text
 */
function stripHtml(html: string | null | undefined): string | null {
  if (!html) return null;
  const text = html
    .replace(/<\/?(?:p|div|br|li|ul|ol|h[1-6])[^>]*>/gi, ' ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
  return text || null;
}

/**
 * Extract list items from HTML (e.g., ingredientsTextHtml <ul><li>...</li></ul>)
 */
function extractHtmlListItems(html: string | null | undefined): string[] {
  if (!html) return [];
  const items: string[] = [];
  const liRegex = /<li[^>]*>([\s\S]*?)<\/li>/gi;
  let match: RegExpExecArray | null;
  while ((match = liRegex.exec(html)) !== null) {
    const cleaned = stripHtml(match[1]);
    if (cleaned) {
      items.push(cleaned);
    }
  }
  if (items.length === 0) {
    const fallback = stripHtml(html);
    if (fallback) items.push(fallback);
  }
  return items;
}

/**
 * Parse a content-search API item into an AlkoRecipe entity.
 * Exported for testing.
 */
export function parseRecipeItem(item: ContentSearchApiItem): AlkoRecipe | null {
  if (!item.id || !item.title) {
    return null;
  }

  const contentType: RecipeContentType =
    item.contentType === 'drinkRecipe' || item.contentType === 'foodRecipe'
      ? item.contentType
      : 'article';

  const locale = item.locale || 'fi-FI';
  const langPrefix = locale.startsWith('sv') ? 'sv' : locale.startsWith('en') ? 'en' : 'fi';
  const slug = (item.fullSlugPath || item.slugId || '').replace(/^\/+/, '');
  const section =
    contentType === 'article'
      ? ''
      : langPrefix === 'sv'
        ? 'recept/'
        : langPrefix === 'en'
          ? 'recipes/'
          : 'reseptit/';
  const url = slug ? `${ALKO_BASE_URL}/${langPrefix}/${section}${slug}` : `${ALKO_BASE_URL}/${langPrefix}`;

  const rawImage = item.mainImage?.cloudinaryUrl || item.mainImage?.contentfulUrl || null;
  const imageUrl = rawImage
    ? rawImage.startsWith('//')
      ? `https:${rawImage}`
      : rawImage
    : null;

  const prepTimeMinutes =
    item.preparationTime?.activeTimeToCook ??
    item.preparationTime?.time ??
    null;

  const seasons = [
    ...(item.filterDrinkSeason || []),
    ...(item.filterSeason || []),
  ];

  return {
    id: item.id,
    contentType,
    locale,
    title: item.title.trim(),
    slug,
    url,
    introduction: stripHtml(item.introductionTextHtml) || stripHtml(item.teaserText) || stripHtml(item.mainText),
    ingredients: extractHtmlListItems(item.ingredientsTextHtml),
    drinkTypes: item.filterDrinkType || [],
    drinkCategories: item.filterDrink || [],
    seasons: [...new Set(seasons)],
    usages: item.filterDrinkUsage || [],
    diets: item.filterDiet || [],
    foodSymbols: item.filterFoodSymbol || [],
    dishTypes: item.filterDishType || [],
    prepTimeMinutes: typeof prepTimeMinutes === 'number' ? prepTimeMinutes : null,
    imageUrl,
    tags: item.tags || [],
  };
}

/**
 * Parse Alko's stores API response into Store entities.
 * By default filters to physical Alko stores (outletType === "1").
 * Set includePickupPoints=true to include pickup points (outletType === "2").
 * Exported for testing.
 */
export function parseStoresApiResponse(
  apiData: StoreApiItem[],
  referenceDate: Date = new Date(),
  includePickupPoints: boolean = false
): Store[] {
  if (!Array.isArray(apiData)) {
    return [];
  }

  const todayStr = formatHelsinkiDate(referenceDate);
  const tomorrowDate = new Date(referenceDate.getTime() + 24 * 60 * 60 * 1000);
  const tomorrowStr = formatHelsinkiDate(tomorrowDate);
  const now = Timestamp.now();

  const normalizeSchedule = (
    entries?: Array<{ hours: string; date: string }>
  ): DailyOpeningHours[] | undefined => {
    if (!Array.isArray(entries) || entries.length === 0) {
      return undefined;
    }
    const normalized: DailyOpeningHours[] = [];
    for (const entry of entries) {
      const hours = normalizeOpeningHours(entry.hours);
      if (entry.date && hours) {
        normalized.push({ date: entry.date, hours });
      }
    }
    return normalized.length > 0 ? normalized : undefined;
  };

  return apiData
    .filter((item) => {
      if (!item.id || !item.name) return false;
      if (includePickupPoints) return true;
      return !item.outletType || item.outletType === '1';
    })
    .map((item) => {
      const rawName = item.name.trim();
      const outletType: '1' | '2' = item.outletType === '2' ? '2' : '1';
      const name =
        outletType === '2' || rawName.toLowerCase().startsWith('alko ')
          ? rawName
          : `Alko ${rawName}`;

      const weeklyHours = normalizeSchedule(item.openHours);
      const holidayExceptions = normalizeSchedule(item.openHoursException);

      const todayEntry = weeklyHours?.find((h) => h.date === todayStr);
      const tomorrowEntry = weeklyHours?.find((h) => h.date === tomorrowStr);

      const openingHoursToday = normalizeOpeningHours(
        todayEntry?.hours ?? item.openDays?.[0] ?? null
      );
      const openingHoursTomorrow = normalizeOpeningHours(
        tomorrowEntry?.hours ?? item.openDays?.[1] ?? null
      );

      const coordinates =
        typeof item.latitude === 'number' && typeof item.longitude === 'number'
          ? { lat: item.latitude, lng: item.longitude }
          : null;

      return {
        id: item.id,
        name,
        city: (item.city || item.postOffice || '').trim(),
        address: (item.address || '').trim(),
        postalCode: (item.postalCode || '').trim(),
        coordinates,
        storeLink: `/fi/myymalat-palvelut/${item.id}`,
        phone: null,
        email: null,
        openingHoursToday,
        openingHoursTomorrow,
        outletType,
        weeklyHours,
        holidayExceptions,
        accessibility: item.unobstructured?.trim() || null,
        updatedAt: now,
      };
    });
}

/**
 * Convert an item from POST /api/search/product?lang=fi into a Product entity.
 * Exported for testing.
 */
export function parseSearchProductToProduct(
  item: SearchProductApiItem,
  referenceTimeMs: number = Date.now()
): Product {
  const now = Timestamp.now();
  const price = typeof item.price === 'number' ? item.price : 0;
  const volume = typeof item.volume === 'number' ? item.volume : 0;
  const pricePerLiter = volume > 0 ? Math.round((price / volume) * 100) / 100 : 0;

  const bottleSize =
    extractPipeLabel(item.packageSizes?.[0]) || (volume > 0 ? `${volume} l` : '');
  const packagingType = extractPipeLabel(item.packageTypes?.[0]);
  const closureType = extractPipeLabel(item.closures?.[0]);
  const assortment = extractPipeLabel(item.selectionTypes?.[0]) || '';

  // Last element of productGroupName is the canonical top-level type (e.g., ["mallasviskit", "viskit"] -> "viskit")
  const type =
    Array.isArray(item.productGroupName) && item.productGroupName.length > 0
      ? item.productGroupName[item.productGroupName.length - 1]
      : '';

  const subtype =
    item.tasteStyleName?.[0] || item.tasteStyleRtdName?.[0] || null;

  const certLabels = (item.certificateClass || [])
    .map((c) => extractPipeLabel(c))
    .filter((c): c is string => Boolean(c));
  const specialGroup = certLabels.length > 0 ? certLabels.join(', ') : null;

  const grapeLabels = (item.grapes || [])
    .map((g) => extractPipeLabel(g))
    .filter((g): g is string => Boolean(g));
  const grapes = grapeLabels.length > 0 ? grapeLabels.join(', ') : null;

  const foodPairings =
    Array.isArray(item.foodSymbolId) && item.foodSymbolId.length > 0
      ? item.foodSymbolId.map(getFoodSymbolName)
      : null;

  const vintageMatch = item.name?.match(/\b(19\d{2}|20\d{2})\b/);
  const vintage = vintageMatch ? parseInt(vintageMatch[1], 10) : null;

  const THIRTY_DAYS_SEC = 30 * 24 * 60 * 60;
  const isNew =
    typeof item.onlineAvailabilityDatetimeTs === 'number' &&
    referenceTimeMs / 1000 - item.onlineAvailabilityDatetimeTs <= THIRTY_DAYS_SEC &&
    referenceTimeMs / 1000 - item.onlineAvailabilityDatetimeTs >= 0;

  return {
    id: item.id,
    name: item.name || '',
    producer: item.producer || '',
    ean: '',
    price,
    pricePerLiter,
    bottleSize,
    packagingType,
    closureType,
    type,
    subtype,
    specialGroup,
    beerType: item.beerStyleName?.[0] || null,
    sortCode: 0,
    country: item.countryName || '',
    region: null,
    vintage,
    grapes,
    labelNotes: null,
    description: item.taste || null,
    notes: item.additionalInfo?.trim() || null,
    tasteProfile: item.taste || null,
    usageTips: null,
    servingSuggestion: null,
    foodPairings,
    certificates: certLabels.length > 0 ? certLabels : null,
    ingredients: null,
    smokiness: null,
    smokinessLabel: null,
    alcoholPercentage: typeof item.abv === 'number' ? item.abv : 0,
    acids: null,
    sugar: null,
    energy: null,
    originalGravity: null,
    colorEBC: null,
    bitternessEBU: null,
    assortment,
    isNew,
    updatedAt: now,
    createdAt: now,
  };
}

/**
 * Alko API client for store availability, product details, stores, and food pairing search.
 * Uses Alko's official JSON REST APIs directly via fetch (no Playwright required).
 */
export class AlkoScraper {
  private rateLimiter: RateLimiter;
  private backoff: ExponentialBackoff;
  private cache: LRUCache<string, AvailabilityResult>;
  private storesCache: LRUCache<string, Store[]>;
  private firestore = getFirestoreService();

  constructor() {
    this.rateLimiter = new RateLimiter(config.scrapeRateLimitMs);
    this.backoff = new ExponentialBackoff();
    this.cache = new LRUCache<string, AvailabilityResult>({
      max: 1000,
      ttl: config.scrapeCacheTtlMs,
    });
    this.storesCache = new LRUCache<string, Store[]>({
      max: 4,
      ttl: 15 * 60 * 1000, // 15 minutes
    });
  }

  /**
   * Perform a JSON fetch against Alko.fi with standard headers and content-type validation
   */
  private async fetchAlkoJson<T>(
    path: string,
    options: { method?: 'GET' | 'POST'; body?: unknown; skipRateLimit?: boolean } = {}
  ): Promise<T> {
    if (!options.skipRateLimit) {
      await this.rateLimiter.throttleWithJitter(500);
    }

    const url = path.startsWith('http') ? path : `${ALKO_BASE_URL}${path}`;
    const headers: Record<string, string> = { ...ALKO_API_HEADERS };
    let bodyStr: string | undefined;

    if (options.body !== undefined) {
      headers['Content-Type'] = 'application/json';
      bodyStr = JSON.stringify(options.body);
    }

    const response = await fetch(url, {
      method: options.method || 'GET',
      headers,
      body: bodyStr,
      signal: AbortSignal.timeout(30000),
    });

    if (!response.ok) {
      throw new Error(`Alko API ${path} returned HTTP ${response.status} ${response.statusText}`);
    }

    const contentType = response.headers.get('content-type') || '';
    if (!contentType.includes('application/json')) {
      throw new Error(`Alko API ${path} returned unexpected content-type: ${contentType}`);
    }

    return (await response.json()) as T;
  }

  /**
   * No-op for backwards compatibility (no browser needed for Alko JSON APIs)
   */
  async init(): Promise<void> {
    return;
  }

  /**
   * No-op for backwards compatibility
   */
  async establishSession(): Promise<void> {
    return;
  }

  /**
   * Fetch online webshop availability for one or more product IDs via:
   * GET /api/intershop/availability/webshop/{id1}:{id2}:...
   */
  async getWebshopAvailability(
    productIds: string[]
  ): Promise<Map<string, WebshopAvailability>> {
    const cleanIds = productIds.map((id) => id.trim()).filter(Boolean);
    if (cleanIds.length === 0) {
      return new Map();
    }

    const joined = cleanIds.map((id) => encodeURIComponent(id)).join(':');
    const apiData = await this.fetchAlkoJson<WebshopAvailabilityApiResponse>(
      `/api/intershop/availability/webshop/${joined}`,
      { skipRateLimit: true }
    );
    return parseWebshopAvailabilityResponse(apiData);
  }

  /**
   * Get store and webshop availability for a product via Alko's JSON APIs:
   * - GET /api/product-api/availability/{productId}
   * - GET /api/intershop/availability/webshop/{productId}
   */
  async getProductAvailability(
    productId: string,
    productName?: string
  ): Promise<AvailabilityResult> {
    const cached = this.cache.get(productId);
    if (cached) {
      logger.debug(`Cache hit for product ${productId}`);
      return { ...cached, fromCache: true };
    }

    logger.info(`Fetching availability for product ${productId} via API`);

    try {
      const [apiData, webshopMap] = await Promise.all([
        this.fetchAlkoJson<AvailabilityApiResponse[]>(
          `/api/product-api/availability/${encodeURIComponent(productId)}`
        ),
        this.getWebshopAvailability([productId]).catch((err) => {
          logger.warn(`Failed to fetch webshop availability for ${productId}`, { error: err });
          return new Map<string, WebshopAvailability>();
        }),
      ]);

      const stores = parseAvailabilityApiResponse(productId, apiData);
      const webshop = webshopMap.get(productId) ?? null;

      const result: AvailabilityResult = {
        productId,
        productName: productName || productId,
        stores,
        webshop,
        checkedAt: new Date(),
        fromCache: false,
      };

      this.cache.set(productId, result);

      if (stores.length > 0) {
        await this.firestore.upsertAvailability(stores);
      }

      this.backoff.reset();
      logger.info(`Found availability in ${stores.length} stores for product ${productId}`, {
        webshopBuyable: webshop?.buyable,
      });

      return result;
    } catch (error) {
      logger.error(`Failed to fetch availability for product ${productId}`, { error });
      await this.backoff.wait();
      throw error;
    }
  }

  /**
   * Get availability from cache or Firestore (without calling Alko API)
   */
  async getCachedAvailability(productId: string): Promise<AvailabilityResult | null> {
    const cached = this.cache.get(productId);
    if (cached) {
      return { ...cached, fromCache: true };
    }

    const stores = await this.firestore.getAvailability(productId);
    if (stores.length > 0) {
      const result: AvailabilityResult = {
        productId,
        productName: productId,
        stores,
        checkedAt: stores[0].checkedAt.toDate(),
        fromCache: true,
      };

      this.cache.set(productId, result);
      return result;
    }

    return null;
  }

  /**
   * Fetch enriched product details from Alko's product JSON API:
   * GET /api/product-api/products/{productId}
   */
  async scrapeProductDetails(productId: string): Promise<EnrichedProductData | null> {
    logger.info(`Fetching product details for ${productId} via API`);

    try {
      const apiData = await this.fetchAlkoJson<ProductApiResponse>(
        `/api/product-api/products/${encodeURIComponent(productId)}`
      );

      const enrichedData = parseProductApiResponse(apiData);
      if (!enrichedData) {
        logger.warn(`No product data returned for ${productId}`);
        return null;
      }

      this.backoff.reset();
      logger.info(`Fetched product details for ${productId}`, {
        hasTaste: !!enrichedData.tasteProfile,
        hasTips: !!enrichedData.usageTips,
        hasIngredients: !!enrichedData.ingredients,
        pairingsCount: enrichedData.foodPairings.length,
        certificatesCount: enrichedData.certificates.length,
        smokiness: enrichedData.smokiness,
        smokinessLabel: enrichedData.smokinessLabel,
      });

      return enrichedData;
    } catch (error) {
      logger.error(`Failed to fetch product details for ${productId}`, { error });
      await this.backoff.wait();
      return null;
    }
  }

  /**
   * Fetch all Alko stores (and optionally pickup points) from /api/stores.
   * Uses a 15-minute memory cache when persist=false.
   */
  async fetchStores(options: {
    includePickupPoints?: boolean;
    persist?: boolean;
  } = {}): Promise<Store[]> {
    const { includePickupPoints = false, persist = false } = options;
    const cacheKey = includePickupPoints ? 'all' : 'stores_only';

    if (!persist) {
      const cached = this.storesCache.get(cacheKey);
      if (cached) {
        return cached;
      }
    }

    logger.info('Fetching Alko stores via /api/stores', { includePickupPoints });

    try {
      const allItems: StoreApiItem[] = [];
      const pageSize = 500;
      let skip = 0;

      while (true) {
        const response = await this.fetchAlkoJson<StoresApiResponse>(
          `/api/stores?limit=${pageSize}&skip=${skip}`,
          { skipRateLimit: skip === 0 }
        );

        const batch = Array.isArray(response.data) ? response.data : [];
        allItems.push(...batch);

        if (batch.length < pageSize || allItems.length >= (response.totalAmount || 0)) {
          break;
        }
        skip += pageSize;
      }

      const storesOnly = parseStoresApiResponse(allItems, new Date(), false);
      const allOutlets = parseStoresApiResponse(allItems, new Date(), true);

      this.storesCache.set('stores_only', storesOnly);
      this.storesCache.set('all', allOutlets);

      const selected = includePickupPoints ? allOutlets : storesOnly;
      logger.info(`Parsed ${selected.length} Alko outlets from ${allItems.length} raw items`);

      if (persist && storesOnly.length > 0) {
        await this.firestore.upsertStores(storesOnly);
        logger.info(`Saved ${storesOnly.length} stores to Firestore`);
      }

      this.backoff.reset();
      return selected;
    } catch (error) {
      logger.error('Failed to fetch stores', { error });
      await this.backoff.wait();
      throw error;
    }
  }

  /**
   * Fetch all physical Alko stores from /api/stores and persist to Firestore
   */
  async scrapeStores(): Promise<Store[]> {
    return this.fetchStores({ includePickupPoints: false, persist: true });
  }

  /**
   * Search products currently in stock at a specific Alko store via:
   * POST /api/search/product?lang=fi with storeId filter
   */
  async searchStoreProducts(options: {
    storeId: string;
    query?: string;
    limit?: number;
  }): Promise<{ products: Product[]; total: number }> {
    const { storeId, query, limit = 200 } = options;
    logger.info(`Searching products in stock at store ${storeId}`, { query, limit });

    try {
      const top = Math.min(Math.max(limit, 1), 1000);
      const body: Record<string, unknown> = {
        filters: [
          {
            field: 'storeId',
            value: [storeId],
            method: 'eq',
          },
        ],
        skip: 0,
        top,
      };
      if (query?.trim()) {
        body.search = query.trim();
      }

      const response = await this.fetchAlkoJson<SearchProductApiResponse>(
        '/api/search/product?lang=fi',
        { method: 'POST', body }
      );

      const products = (response.value || []).map((item) => parseSearchProductToProduct(item));
      const total = typeof response['@odata.count'] === 'number' ? response['@odata.count'] : products.length;

      this.backoff.reset();
      logger.info(`Found ${total} products in stock at store ${storeId} (returned ${products.length})`);

      return { products, total };
    } catch (error) {
      logger.error(`Failed to search store ${storeId} products`, { error });
      await this.backoff.wait();
      throw error;
    }
  }

  /**
   * Search Alko's official cocktail, mocktail, and food recipes via:
   * POST /api/content-search
   */
  async searchRecipes(options: {
    query?: string;
    type?: 'drink' | 'food' | 'article' | 'all';
    drinkType?: string;
    locale?: 'fi' | 'sv' | 'en';
    limit?: number;
  }): Promise<RecipeSearchResult> {
    const { query, type = 'all', drinkType, locale = 'fi', limit = 10 } = options;
    const localeMap: Record<'fi' | 'sv' | 'en', string> = {
      fi: 'fi-FI',
      sv: 'sv-FI',
      en: 'en-US',
    };
    const apiLocale = localeMap[locale];

    // If user didn't pass a text query but passed drinkType (e.g., "Mocktail"), use it as search hint
    const searchTerm = query?.trim() || drinkType?.trim() || '';
    const fetchTop = Math.min(Math.max(limit * 5, 40), 100);

    logger.info('Searching Alko recipes via /api/content-search', {
      searchTerm,
      type,
      drinkType,
      locale: apiLocale,
    });

    try {
      const response = await this.fetchAlkoJson<ContentSearchApiResponse>(
        '/api/content-search',
        {
          method: 'POST',
          body: {
            search: searchTerm,
            top: fetchTop,
            locale: apiLocale,
          },
        }
      );

      let recipes = (response.value || [])
        .map(parseRecipeItem)
        .filter((r): r is AlkoRecipe => r !== null);

      // Filter by contentType
      if (type === 'drink') {
        recipes = recipes.filter((r) => r.contentType === 'drinkRecipe');
      } else if (type === 'food') {
        recipes = recipes.filter((r) => r.contentType === 'foodRecipe');
      } else if (type === 'article') {
        recipes = recipes.filter((r) => r.contentType === 'article');
      } else {
        // Default 'all' prioritizes actual recipes (drink + food) over general articles when query is recipe-oriented
        // Keep all content types so callers can see everything
      }

      // Filter by drinkType (e.g., "Cocktail", "Mocktail", "Glögi", "Spritz")
      if (drinkType?.trim()) {
        const dtLower = drinkType.trim().toLowerCase();
        recipes = recipes.filter((r) =>
          r.drinkTypes.some((t) => t.toLowerCase().includes(dtLower))
        );
      }

      const total = recipes.length;
      this.backoff.reset();

      return {
        recipes: recipes.slice(0, limit),
        total,
        locale: apiLocale,
      };
    } catch (error) {
      logger.error('Failed to search Alko recipes', { error });
      await this.backoff.wait();
      throw error;
    }
  }

  /**
   * Search products by food symbol via Alko's search API:
   * POST /api/search/product?lang=fi
   */
  async searchByFoodSymbol(
    foodSymbolId: string,
    limit: number = 20
  ): Promise<string[]> {
    logger.info(`Searching products by food symbol via API: ${foodSymbolId}`);

    try {
      const top = Math.min(Math.max(limit, 1), 100);
      const response = await this.fetchAlkoJson<SearchProductApiResponse>(
        '/api/search/product?lang=fi',
        {
          method: 'POST',
          body: {
            filters: [
              {
                field: 'foodSymbolId',
                value: [foodSymbolId],
                method: 'eq',
              },
            ],
            skip: 0,
            top,
          },
        }
      );

      const productIds = (response.value || [])
        .map((item) => item.id)
        .filter((id): id is string => Boolean(id));

      this.backoff.reset();
      logger.info(`Found ${productIds.length} products for food symbol ${foodSymbolId}`);

      return productIds;
    } catch (error) {
      logger.error(`Failed to search by food symbol ${foodSymbolId}`, { error });
      await this.backoff.wait();
      throw error;
    }
  }

  /**
   * Fetch the full Alko product catalog via paginated POST /api/search/product?lang=fi
   */
  async fetchAllProducts(): Promise<Product[]> {
    logger.info('Fetching full Alko product catalog via /api/search/product');

    const products: Product[] = [];
    const seenIds = new Set<string>();
    const pageSize = 1000;
    let skip = 0;
    let totalCount = Infinity;

    while (skip < totalCount) {
      const response = await this.fetchAlkoJson<SearchProductApiResponse>(
        '/api/search/product?lang=fi',
        {
          method: 'POST',
          body: { skip, top: pageSize },
          skipRateLimit: skip === 0,
        }
      );

      if (typeof response['@odata.count'] === 'number') {
        totalCount = response['@odata.count'];
      }

      const items = response.value || [];
      if (items.length === 0) {
        break;
      }

      for (const item of items) {
        if (item.id && !seenIds.has(item.id)) {
          seenIds.add(item.id);
          products.push(parseSearchProductToProduct(item));
        }
      }

      logger.info(`Fetched catalog page: ${products.length}/${totalCount} products`);
      skip += items.length;

      if (items.length < pageSize) {
        break;
      }
    }

    this.backoff.reset();
    return products;
  }

  /**
   * Close resources (no-op since fetch is stateless)
   */
  async close(): Promise<void> {
    return;
  }

  /**
   * Always ready when using stateless JSON APIs
   */
  isInitialized(): boolean {
    return true;
  }
}

// Singleton instance
let scraperInstance: AlkoScraper | null = null;

export function getAlkoScraper(): AlkoScraper {
  if (!scraperInstance) {
    scraperInstance = new AlkoScraper();
  }
  return scraperInstance;
}
