import { chromium, Browser, BrowserContext, Page } from 'playwright';
import { createHash } from 'crypto';
import { LRUCache } from 'lru-cache';
import { logger } from '../utils/logger.js';
import { RateLimiter, ExponentialBackoff } from '../utils/rate-limiter.js';
import { getFirestoreService } from './firestore.js';
import type { VivinoRating, VivinoRatingResult } from '../types/vivino.js';

const ALLOWED_VIVINO_HOSTS = new Set(['www.vivino.com', 'vivino.com']);

/**
 * Validate that a URL is a safe HTTPS Vivino wine URL (prevents SSRF).
 * Throws an Error if invalid.
 */
export function validateVivinoUrl(rawUrl: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('Invalid Vivino URL format');
  }

  if (parsed.protocol !== 'https:') {
    throw new Error('Vivino URL must use HTTPS');
  }

  if (!ALLOWED_VIVINO_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new Error('URL must point to vivino.com');
  }

  if (!parsed.pathname.includes('/wines/') && !/\/w\/\d+/.test(parsed.pathname)) {
    throw new Error('URL must be a Vivino wine page (/wines/... or /w/{id})');
  }

  return parsed.toString();
}

/**
 * Convert any lookup string (wine name + winery, or URL) into a safe Firestore document ID.
 * Firestore document IDs cannot contain '/'.
 */
export function toVivinoCacheKey(rawKey: string): string {
  return createHash('sha256').update(rawKey.trim().toLowerCase()).digest('hex');
}

/**
 * Parse a Vivino average rating string (e.g., "4.3" -> 4.3).
 */
export function parseVivinoRatingValue(ratingText: string | null): number | null {
  if (!ratingText) return null;
  const rating = parseFloat(ratingText);
  return isNaN(rating) ? null : rating;
}

/**
 * Parse a Vivino ratings count string (e.g., "1,234 ratings" -> 1234).
 */
export function parseVivinoRatingsCount(countText: string | null): number {
  if (!countText) return 0;
  const countMatch = countText.match(/[\d,]+/);
  if (countMatch) {
    return parseInt(countMatch[0].replace(/,/g, ''), 10);
  }
  return 0;
}

/**
 * Vivino website scraper for wine ratings
 * Uses Playwright with isolated per-request pages to avoid concurrent navigation races.
 * Caches results in Firestore (persistent) with in-memory L1 cache (1 hour).
 */
export class VivinoScraper {
  private browser: Browser | null = null;
  private context: BrowserContext | null = null;
  private rateLimiter: RateLimiter;
  private backoff: ExponentialBackoff;
  private memoryCache: LRUCache<string, VivinoRatingResult>;

  constructor() {
    this.rateLimiter = new RateLimiter(3000);
    this.backoff = new ExponentialBackoff();
    this.memoryCache = new LRUCache<string, VivinoRatingResult>({
      max: 500,
      ttl: 60 * 60 * 1000, // 1 hour
    });
  }

  /**
   * Initialize the browser and context
   */
  async init(): Promise<void> {
    if (this.browser && this.context) {
      return;
    }

    logger.info('Initializing Playwright browser for Vivino');

    this.browser = await chromium.launch({
      headless: true,
      args: [
        '--disable-blink-features=AutomationControlled',
        '--disable-features=IsolateOrigins,site-per-process',
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--disable-gpu',
        '--no-zygote',
        '--single-process',
        '--disable-extensions',
        '--disable-background-networking',
        '--js-flags=--max-old-space-size=512',
      ],
    });

    this.context = await this.browser.newContext({
      userAgent:
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      viewport: { width: 1920, height: 1080 },
      locale: 'en-US',
    });

    await this.context.addInitScript(`
      Object.defineProperty(navigator, 'webdriver', {
        get: () => undefined,
      });
      window.chrome = { runtime: {} };
    `);

    logger.info('Vivino browser initialized');
  }

  /**
   * Open an isolated page for a single scrape request
   */
  private async withPage<T>(fn: (page: Page) => Promise<T>): Promise<T> {
    if (!this.browser || !this.context) {
      await this.init();
    }
    const page = await this.context!.newPage();
    try {
      return await fn(page);
    } finally {
      await page.close().catch(() => {});
    }
  }

  /**
   * Check cache for a rating (memory first, then Firestore)
   */
  private async getCachedRating(cacheKey: string): Promise<VivinoRatingResult | null> {
    const memoryCached = this.memoryCache.get(cacheKey);
    if (memoryCached) {
      logger.debug(`Memory cache hit for: ${cacheKey}`);
      return { ...memoryCached, fromCache: true };
    }

    try {
      const firestore = getFirestoreService();
      const storedRating = await firestore.getVivinoRating(cacheKey);
      if (storedRating) {
        logger.debug(`Firestore cache hit for: ${cacheKey}`);
        const result: VivinoRatingResult = {
          found: true,
          rating: {
            wineName: storedRating.wineName,
            winery: storedRating.winery,
            averageRating: storedRating.averageRating,
            ratingsCount: storedRating.ratingsCount,
            vivinoUrl: storedRating.vivinoUrl,
            fetchedAt: storedRating.fetchedAt.toDate(),
          },
          error: null,
          fromCache: true,
        };
        this.memoryCache.set(cacheKey, result);
        return result;
      }
    } catch (error) {
      logger.warn('Failed to check Firestore cache', { error });
    }

    return null;
  }

  /**
   * Store a rating in both caches
   */
  private async cacheRating(cacheKey: string, result: VivinoRatingResult): Promise<void> {
    this.memoryCache.set(cacheKey, result);

    if (result.found && result.rating) {
      try {
        const firestore = getFirestoreService();
        await firestore.setVivinoRating(cacheKey, {
          wineName: result.rating.wineName,
          winery: result.rating.winery,
          averageRating: result.rating.averageRating,
          ratingsCount: result.rating.ratingsCount,
          vivinoUrl: result.rating.vivinoUrl,
        });
        logger.debug(`Stored Vivino rating in Firestore cache: ${cacheKey}`);
      } catch (error) {
        logger.warn('Failed to store rating in Firestore cache', { error });
      }
    }
  }

  /**
   * Extract rating data from a loaded Vivino wine page
   */
  private async extractRatingFromPage(page: Page): Promise<{
    wineName: string | null;
    winery: string | null;
    averageRating: string | null;
    ratingsCount: string | null;
  }> {
    return page.evaluate(`
      (() => {
        const nameEl = document.querySelector('h1, [class*="wineName"]');
        const wineryEl = document.querySelector('[class*="winery"], [data-testid="winery"]');
        const ratingEl = document.querySelector('[class*="vivinoRating_averageValue"], [class*="averageValue"]');
        const countEl = document.querySelector('[class*="vivinoRating_caption"], [class*="ratingCount"]');

        return {
          wineName: nameEl?.textContent?.trim() || null,
          winery: wineryEl?.textContent?.trim() || null,
          averageRating: ratingEl?.textContent?.trim() || null,
          ratingsCount: countEl?.textContent?.trim() || null,
        };
      })()
    `);
  }

  /**
   * Search for a wine on Vivino by name and get its rating
   */
  async getWineRating(wineName: string, winery?: string): Promise<VivinoRatingResult> {
    const cacheKey = toVivinoCacheKey(`${wineName}|${winery || ''}`);

    const cached = await this.getCachedRating(cacheKey);
    if (cached) {
      return cached;
    }

    await this.rateLimiter.throttleWithJitter();
    logger.info(`Searching Vivino for: ${wineName}`);

    try {
      return await this.withPage(async (page) => {
        const searchQuery = winery ? `${winery} ${wineName}` : wineName;
        const searchUrl = `https://www.vivino.com/search/wines?q=${encodeURIComponent(searchQuery)}`;

        await page.goto(searchUrl, {
          waitUntil: 'domcontentloaded',
          timeout: 30000,
        });

        await page.waitForTimeout(3000);

        const pageContent = (await page.content()).toLowerCase();
        if (pageContent.includes('confirm you are human') || pageContent.includes('captcha')) {
          logger.warn('Vivino bot detection triggered');
          return {
            found: false,
            rating: null,
            error: 'Vivino requires human verification. Please try again later.',
            fromCache: false,
          };
        }

        const wineUrl: string | null = await page.evaluate(`
          (() => {
            const vintageLink = document.querySelector('a[data-testid="vintagePageLink"]');
            if (vintageLink) {
              return vintageLink.getAttribute('href');
            }

            const wineLinks = document.querySelectorAll('a[href*="/w/"]');
            for (const link of wineLinks) {
              const href = link.getAttribute('href');
              if (href && /\\/w\\/\\d+/.test(href)) {
                return href;
              }
            }

            const wineCard = document.querySelector('[class*="wineCard__cardLink"]');
            if (wineCard) {
              return wineCard.getAttribute('href');
            }

            return null;
          })()
        `);

        if (!wineUrl) {
          logger.info(`No wine found on Vivino for: ${wineName}`);
          const result: VivinoRatingResult = {
            found: false,
            rating: null,
            error: null,
            fromCache: false,
          };
          this.memoryCache.set(cacheKey, result);
          return result;
        }

        const fullWineUrl = wineUrl.startsWith('http') ? wineUrl : `https://www.vivino.com${wineUrl}`;

        await this.rateLimiter.throttleWithJitter();
        await page.goto(fullWineUrl, {
          waitUntil: 'domcontentloaded',
          timeout: 30000,
        });

        await page.waitForTimeout(2000);

        const ratingData = await this.extractRatingFromPage(page);
        const hasNotEnoughRatings = ratingData.ratingsCount?.toLowerCase().includes('not enough');

        if (!ratingData.averageRating) {
          const errorMessage = hasNotEnoughRatings
            ? 'Wine found on Vivino but does not have enough ratings yet'
            : 'Wine page found but rating data could not be extracted';

          logger.info(`No rating data found for: ${wineName}`, { hasNotEnoughRatings });
          const result: VivinoRatingResult = {
            found: false,
            rating: null,
            error: errorMessage,
            fromCache: false,
          };
          this.memoryCache.set(cacheKey, result);
          return result;
        }

        const averageRating = parseVivinoRatingValue(ratingData.averageRating);
        if (averageRating === null) {
          logger.warn(`Could not parse rating: ${ratingData.averageRating}`);
          return {
            found: false,
            rating: null,
            error: `Could not parse rating value: ${ratingData.averageRating}`,
            fromCache: false,
          };
        }

        const ratingsCount = parseVivinoRatingsCount(ratingData.ratingsCount);

        const rating: VivinoRating = {
          wineName: ratingData.wineName || wineName,
          winery: ratingData.winery,
          averageRating,
          ratingsCount,
          vivinoUrl: fullWineUrl,
          fetchedAt: new Date(),
        };

        const result: VivinoRatingResult = {
          found: true,
          rating,
          error: null,
          fromCache: false,
        };

        await this.cacheRating(cacheKey, result);
        this.backoff.reset();
        logger.info(`Found Vivino rating for ${wineName}: ${averageRating} (${ratingsCount} ratings)`);

        return result;
      });
    } catch (error) {
      logger.error(`Failed to get Vivino rating for ${wineName}`, { error });
      await this.backoff.wait();

      return {
        found: false,
        rating: null,
        error: error instanceof Error ? error.message : 'Unknown error occurred',
        fromCache: false,
      };
    }
  }

  /**
   * Get rating by direct Vivino URL (validated to prevent SSRF)
   */
  async getRatingByUrl(vivinoUrl: string): Promise<VivinoRatingResult> {
    let validatedUrl: string;
    try {
      validatedUrl = validateVivinoUrl(vivinoUrl);
    } catch (error) {
      return {
        found: false,
        rating: null,
        error: error instanceof Error ? error.message : 'Invalid Vivino URL',
        fromCache: false,
      };
    }

    const cacheKey = toVivinoCacheKey(validatedUrl);

    const cached = await this.getCachedRating(cacheKey);
    if (cached) {
      return cached;
    }

    await this.rateLimiter.throttleWithJitter();
    logger.info(`Fetching Vivino rating from: ${validatedUrl}`);

    try {
      return await this.withPage(async (page) => {
        await page.goto(validatedUrl, {
          waitUntil: 'domcontentloaded',
          timeout: 30000,
        });

        await page.waitForTimeout(2000);

        const pageContent = (await page.content()).toLowerCase();
        if (pageContent.includes('confirm you are human') || pageContent.includes('captcha')) {
          logger.warn('Vivino bot detection triggered');
          return {
            found: false,
            rating: null,
            error: 'Vivino requires human verification. Please try again later.',
            fromCache: false,
          };
        }

        const ratingData = await this.extractRatingFromPage(page);
        const hasNotEnoughRatings = ratingData.ratingsCount?.toLowerCase().includes('not enough');

        if (!ratingData.averageRating) {
          const errorMessage = hasNotEnoughRatings
            ? 'Wine found on Vivino but does not have enough ratings yet'
            : 'Wine page found but rating data could not be extracted';

          return {
            found: false,
            rating: null,
            error: errorMessage,
            fromCache: false,
          };
        }

        const averageRating = parseVivinoRatingValue(ratingData.averageRating);
        if (averageRating === null) {
          return {
            found: false,
            rating: null,
            error: `Could not parse rating value: ${ratingData.averageRating}`,
            fromCache: false,
          };
        }

        const ratingsCount = parseVivinoRatingsCount(ratingData.ratingsCount);

        const rating: VivinoRating = {
          wineName: ratingData.wineName || 'Unknown',
          winery: ratingData.winery,
          averageRating,
          ratingsCount,
          vivinoUrl: validatedUrl,
          fetchedAt: new Date(),
        };

        const result: VivinoRatingResult = {
          found: true,
          rating,
          error: null,
          fromCache: false,
        };

        await this.cacheRating(cacheKey, result);
        this.backoff.reset();
        logger.info(`Got Vivino rating: ${averageRating} (${ratingsCount} ratings)`);

        return result;
      });
    } catch (error) {
      logger.error('Failed to get Vivino rating from URL', { error });
      await this.backoff.wait();

      return {
        found: false,
        rating: null,
        error: error instanceof Error ? error.message : 'Unknown error occurred',
        fromCache: false,
      };
    }
  }

  /**
   * Close the browser
   */
  async close(): Promise<void> {
    if (this.browser) {
      await this.browser.close();
      this.browser = null;
      this.context = null;
      logger.info('Vivino browser closed');
    }
  }

  /**
   * Check if the scraper is initialized
   */
  isInitialized(): boolean {
    return this.browser !== null;
  }
}

// Singleton instance
let vivinoScraperInstance: VivinoScraper | null = null;

export function getVivinoScraper(): VivinoScraper {
  if (!vivinoScraperInstance) {
    vivinoScraperInstance = new VivinoScraper();
  }
  return vivinoScraperInstance;
}
