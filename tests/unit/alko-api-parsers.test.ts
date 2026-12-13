import { describe, it, expect } from 'vitest';
import {
  parseAvailabilityApiResponse,
  parseWebshopAvailabilityResponse,
  parseProductApiResponse,
  parseStoresApiResponse,
  parseSearchProductToProduct,
  parseRecipeItem,
  normalizeOpeningHours,
  type AvailabilityApiResponse,
  type WebshopAvailabilityApiResponse,
  type ProductApiResponse,
  type StoreApiItem,
  type SearchProductApiItem,
  type ContentSearchApiItem,
} from '../../src/services/scraper.js';
import { calculateDistanceKm } from '../../src/tools/find-nearby-stores.js';
import {
  validateVivinoUrl,
  toVivinoCacheKey,
  parseVivinoRatingValue,
  parseVivinoRatingsCount,
} from '../../src/services/vivino-scraper.js';

describe('New Alko JSON API Parsers', () => {
  describe('parseAvailabilityApiResponse (real export)', () => {
    it('preserves city and filters out zero-stock stores', () => {
      const input: AvailabilityApiResponse[] = [
        {
          id: '2102',
          count: 10,
          storeName: 'Helsinki keskusta Arkadia',
          outletType: '1',
          address: 'Arkadiankatu 10',
          latitude: 60.17,
          longitude: 24.93,
          openHours: [],
          city: 'HELSINKI',
          postalCode: '00100',
          open: true,
        },
        {
          id: '2103',
          count: 0,
          storeName: 'Helsinki Kasarmitori',
          outletType: '1',
          address: 'Kasarmikatu 21',
          latitude: 60.16,
          longitude: 24.94,
          openHours: [],
          city: 'HELSINKI',
          postalCode: '00130',
          open: false,
        },
      ];

      const result = parseAvailabilityApiResponse('004246', input);
      expect(result).toHaveLength(1);
      expect(result[0].city).toBe('HELSINKI');
      expect(result[0].status).toBe('in_stock');
    });
  });

  describe('parseProductApiResponse', () => {
    it('extracts enriched wine data from /api/product-api/products/{id}', () => {
      const apiResp: ProductApiResponse = {
        status: 200,
        data: {
          productId: '004246',
          name: 'Hannibal',
          adjectives: ['Punainen', 'keskitäyteläinen', 'makea'],
          marketingUsage: 'Juustoille, digestiiviksi ja seurusteluun.',
          ingredients: 'Sisältää sulfiitteja',
          ingredientsList: 'Rypäleet, Säilöntäaine (E 202)',
          classifications: [
            { symbolId: 'foodSymbol_Seurustelujuoma' },
            { symbolId: 'foodSymbol_Miedot_juustot' },
          ],
          certificates: { organic: true, cultivation: true, production: false, ethical: false },
          communicationCertificates: [
            { type: 'cultivation', names: [{ name: 'Luomu', id: 'certificate_001' }] },
          ],
          characteristics: [{ type: 'vegan', symbolId: 'certificate_005' }],
          scales: [{ title: 'Täyteläisyys', value: 2, label: 'keskitäyteläinen', numOfItems: 4 }],
        },
      };

      const parsed = parseProductApiResponse(apiResp);
      expect(parsed).not.toBeNull();
      expect(parsed!.tasteProfile).toBe('Punainen, keskitäyteläinen, makea');
      expect(parsed!.usageTips).toBe('Juustoille, digestiiviksi ja seurusteluun.');
      expect(parsed!.foodPairings).toEqual(['Seurustelujuoma', 'Miedot juustot']);
      expect(parsed!.certificates).toContain('Luomu');
      expect(parsed!.certificates).toContain('Vegaaneille soveltuva tuote');
      expect(parsed!.certificates).toContain('Viljely');
      expect(parsed!.ingredients).toBe('Rypäleet, Säilöntäaine (E 202)');
      expect(parsed!.smokiness).toBeNull();
    });

    it('extracts whiskey smokiness scale from Savuisuus scale', () => {
      const apiResp: ProductApiResponse = {
        status: 200,
        data: {
          productId: '133727',
          name: 'Laphroaig Quarter Cask Single Malt',
          adjectives: ['Kullankeltainen', 'voimakkaan savuinen'],
          scales: [{ title: 'Savuisuus', value: 4, label: 'voimakkaan savuinen', numOfItems: 5 }],
        },
      };

      const parsed = parseProductApiResponse(apiResp);
      expect(parsed!.smokiness).toBe(4);
      expect(parsed!.smokinessLabel).toBe('voimakkaan savuinen');
    });

    it('returns null when data is missing', () => {
      expect(parseProductApiResponse(null)).toBeNull();
      expect(parseProductApiResponse({})).toBeNull();
    });
  });

  describe('parseStoresApiResponse', () => {
    it('filters to physical Alko stores (outletType=1) and resolves Helsinki dates', () => {
      const refDate = new Date('2026-12-13T12:00:00Z');
      const items: StoreApiItem[] = [
        {
          id: '2440',
          name: 'Akaa Toijala',
          address: 'Valtatie 1',
          postalCode: '37800',
          city: 'Akaa',
          outletType: '1',
          latitude: 61.167988,
          longitude: 23.8672,
          openHours: [
            { date: '2026-12-13', hours: 'Kiinni' },
            { date: '2026-12-14', hours: '9–20' },
          ],
        },
        {
          id: '9001',
          name: 'Noutopiste Testi',
          address: 'Testitie 1',
          postalCode: '00100',
          city: 'Helsinki',
          outletType: '2',
        },
      ];

      const stores = parseStoresApiResponse(items, refDate);
      expect(stores).toHaveLength(1);
      expect(stores[0].id).toBe('2440');
      expect(stores[0].name).toBe('Alko Akaa Toijala');
      expect(stores[0].city).toBe('Akaa');
      expect(stores[0].coordinates).toEqual({ lat: 61.167988, lng: 23.8672 });
      expect(stores[0].openingHoursToday).toBe('Kiinni');
      expect(stores[0].openingHoursTomorrow).toBe('9-20');
    });

    it('normalizes en-dash and em-dash in opening hours', () => {
      expect(normalizeOpeningHours('9–20')).toBe('9-20');
      expect(normalizeOpeningHours('10—18')).toBe('10-18');
      expect(normalizeOpeningHours('Kiinni')).toBe('Kiinni');
      expect(normalizeOpeningHours(null)).toBeNull();
    });

    it('includes pickup points, weeklyHours, holidayExceptions, and accessibility when requested', () => {
      const refDate = new Date('2026-12-13T12:00:00Z');
      const items: StoreApiItem[] = [
        {
          id: '2440',
          name: 'Akaa Toijala',
          address: 'Valtatie 1',
          postalCode: '37800',
          city: 'Akaa',
          outletType: '1',
          latitude: 61.167988,
          longitude: 23.8672,
          unobstructured: 'Esteetön',
          openHours: [
            { date: '2026-12-13', hours: 'Kiinni' },
            { date: '2026-12-14', hours: '9–20' },
          ],
          openHoursException: [{ date: '2026-12-20', hours: '10–18' }],
        },
        {
          id: '9001',
          name: 'Noutopiste Testi',
          address: 'Testitie 1',
          postalCode: '00100',
          city: 'Helsinki',
          outletType: '2',
          latitude: 60.17,
          longitude: 24.94,
        },
      ];

      const allOutlets = parseStoresApiResponse(items, refDate, true);
      expect(allOutlets).toHaveLength(2);
      expect(allOutlets[0].weeklyHours).toEqual([
        { date: '2026-12-13', hours: 'Kiinni' },
        { date: '2026-12-14', hours: '9-20' },
      ]);
      expect(allOutlets[0].holidayExceptions).toEqual([{ date: '2026-12-20', hours: '10-18' }]);
      expect(allOutlets[0].accessibility).toBe('Esteetön');
      expect(allOutlets[1].outletType).toBe('2');
      expect(allOutlets[1].name).toBe('Noutopiste Testi');
    });
  });

  describe('parseWebshopAvailabilityResponse', () => {
    it('parses batch webshop availability elements keyed by sku', () => {
      const resp: WebshopAvailabilityApiResponse = {
        success: true,
        elements: [
          {
            sku: '004246',
            buyable: true,
            inStore: true,
            estimatedAvailabilityAmount: 87,
            estimatedAvailabilityDate: '2026-12-14',
            hasSupplierStock: true,
            availabilityColor: 'green',
          },
          {
            sku: '133727',
            buyable: false,
            inStore: true,
            estimatedAvailabilityAmount: 0,
            hasSupplierStock: false,
            availabilityColor: 'red',
          },
        ],
      };

      const map = parseWebshopAvailabilityResponse(resp);
      expect(map.size).toBe(2);
      expect(map.get('004246')).toEqual({
        buyable: true,
        inStore: true,
        estimatedAvailabilityAmount: 87,
        estimatedAvailabilityDate: '2026-12-14',
        hasSupplierStock: true,
        availabilityColor: 'green',
      });
      expect(map.get('133727')?.buyable).toBe(false);
    });

    it('returns empty map on null/empty input', () => {
      expect(parseWebshopAvailabilityResponse(null).size).toBe(0);
      expect(parseWebshopAvailabilityResponse({}).size).toBe(0);
    });
  });

  describe('parseRecipeItem', () => {
    it('parses drinkRecipe HTML fields into clean AlkoRecipe', () => {
      const item: ContentSearchApiItem = {
        id: 'RdjXrG1fRvBhi8xHUji4n_fi-FI',
        contentType: 'drinkRecipe',
        locale: 'fi-FI',
        title: 'Negroni Sbagliato',
        slugId: 'negroni-sbagliato',
        fullSlugPath: 'negroni-sbagliato',
        introductionTextHtml: '<p>Klassikko <strong>vermutilla</strong>.</p>',
        ingredientsTextHtml: '<ul><li><p>2 cl katkeroa</p></li><li><p>2 cl vermuttia</p></li></ul>',
        filterDrinkType: ['Cocktail'],
        filterDrink: ['Katkero', 'Vermutti'],
        filterDrinkSeason: ['Kesä'],
        filterDrinkUsage: ['Aperitiivi'],
        preparationTime: { activeTimeToCook: 5 },
        mainImage: { contentfulUrl: '//images.eu.ctfassets.net/test.jpg' },
      };

      const recipe = parseRecipeItem(item);
      expect(recipe).not.toBeNull();
      expect(recipe!.title).toBe('Negroni Sbagliato');
      expect(recipe!.contentType).toBe('drinkRecipe');
      expect(recipe!.url).toBe('https://www.alko.fi/fi/reseptit/negroni-sbagliato');
      expect(recipe!.introduction).toBe('Klassikko vermutilla.');
      expect(recipe!.ingredients).toEqual(['2 cl katkeroa', '2 cl vermuttia']);
      expect(recipe!.drinkTypes).toEqual(['Cocktail']);
      expect(recipe!.prepTimeMinutes).toBe(5);
      expect(recipe!.imageUrl).toBe('https://images.eu.ctfassets.net/test.jpg');
    });

    it('returns null when id or title is missing', () => {
      expect(parseRecipeItem({ id: '1' })).toBeNull();
      expect(parseRecipeItem({ title: 'No ID' })).toBeNull();
    });
  });

  describe('calculateDistanceKm (Haversine)', () => {
    it('computes accurate distances between Finnish coordinates', () => {
      expect(calculateDistanceKm(60.1699, 24.9384, 60.1699, 24.9384)).toBe(0);
      // Helsinki center to Tampere center (~160 km)
      const helToTre = calculateDistanceKm(60.1699, 24.9384, 61.4978, 23.7610);
      expect(helToTre).toBeGreaterThan(150);
      expect(helToTre).toBeLessThan(170);
    });
  });

  describe('parseSearchProductToProduct', () => {
    it('maps search API product item to Product entity', () => {
      const item: SearchProductApiItem = {
        id: '946004',
        name: 'Bava Barolo di Castiglione Falletto 2018',
        producer: 'Bava',
        price: 55.99,
        volume: 0.75,
        abv: 13.5,
        taste: 'Tummanpunainen, täyteläinen',
        countryName: 'Italia',
        productGroupName: ['punaviinit', 'punaviinit'],
        tasteStyleName: ['roteva & voimakas'],
        certificateClass: [
          'certificateId|certificate_001|Luomu',
          'certificateId|certificate_005|Vegaaneille soveltuva tuote',
        ],
        grapes: ['grapeId|grape_nebbiolo|Nebbiolo'],
        packageSizes: ['packageSizeId|packageSize_0x75|0,75 l'],
        packageTypes: ['packageTypeId|packageType_pullo|lasipullo'],
        closures: ['closureId|closure_Luonnonkorkki|luonnonkorkki'],
        selectionTypes: ['selectionTypeId|selectionType_003|tilausvalikoima'],
        foodSymbolId: ['foodSymbol_Grilliruoka', 'foodSymbol_Voimakkaat_juustot'],
      };

      const product = parseSearchProductToProduct(item);
      expect(product.id).toBe('946004');
      expect(product.type).toBe('punaviinit');
      expect(product.subtype).toBe('roteva & voimakas');
      expect(product.pricePerLiter).toBe(74.65);
      expect(product.bottleSize).toBe('0,75 l');
      expect(product.packagingType).toBe('lasipullo');
      expect(product.closureType).toBe('luonnonkorkki');
      expect(product.assortment).toBe('tilausvalikoima');
      expect(product.vintage).toBe(2018);
      expect(product.grapes).toBe('Nebbiolo');
      expect(product.specialGroup).toBe('Luomu, Vegaaneille soveltuva tuote');
      expect(product.foodPairings).toEqual(['Grilliruoka', 'Voimakkaat juustot']);
    });
  });

  describe('Vivino security & cache key helpers', () => {
    it('accepts valid HTTPS Vivino wine URLs', () => {
      expect(validateVivinoUrl('https://www.vivino.com/wines/1129971')).toBe(
        'https://www.vivino.com/wines/1129971'
      );
      expect(validateVivinoUrl('https://www.vivino.com/en/chateau-margaux/w/1395973')).toBe(
        'https://www.vivino.com/en/chateau-margaux/w/1395973'
      );
    });

    it('rejects SSRF / non-Vivino / non-HTTPS URLs', () => {
      expect(() => validateVivinoUrl('http://169.254.169.254/latest/meta-data/')).toThrow();
      expect(() => validateVivinoUrl('file:///etc/passwd')).toThrow();
      expect(() => validateVivinoUrl('https://evil.com/wines/123')).toThrow();
      expect(() => validateVivinoUrl('https://www.vivino.com.evil.com/wines/123')).toThrow();
      expect(() => validateVivinoUrl('http://www.vivino.com/wines/123')).toThrow();
      expect(() => validateVivinoUrl('https://www.vivino.com/about')).toThrow();
    });

    it('produces Firestore-safe cache keys without slashes', () => {
      const key1 = toVivinoCacheKey('https://www.vivino.com/en/chateau-margaux/w/1395973');
      const key2 = toVivinoCacheKey('Cabernet/Merlot|Winery');
      expect(key1).not.toContain('/');
      expect(key2).not.toContain('/');
      expect(key1).toMatch(/^[a-f0-9]{64}$/);
      expect(toVivinoCacheKey('Wine|A')).toBe(toVivinoCacheKey('wine|a'));
    });

    it('parses rating value and ratings count', () => {
      expect(parseVivinoRatingValue('4.3')).toBe(4.3);
      expect(parseVivinoRatingValue('invalid')).toBeNull();
      expect(parseVivinoRatingsCount('1,234 ratings')).toBe(1234);
      expect(parseVivinoRatingsCount(null)).toBe(0);
    });
  });
});
