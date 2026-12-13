import { describe, it, expect } from 'vitest';
import {
  parseAvailabilityApiResponse,
  parseProductApiResponse,
  parseStoresApiResponse,
  parseSearchProductToProduct,
  normalizeOpeningHours,
  type AvailabilityApiResponse,
  type ProductApiResponse,
  type StoreApiItem,
  type SearchProductApiItem,
} from '../../src/services/scraper.js';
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
