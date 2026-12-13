/**
 * Alko food pairing symbols
 * These map to foodSymbolId filter values in Alko's search API
 * (POST https://www.alko.fi/api/search/product?lang=fi)
 */

/**
 * Food symbol definition
 */
export interface FoodSymbol {
  /** Display name in Finnish */
  name: string;
  /** Internal ID used in Alko search API (e.g., "foodSymbol_Ayriaiset") */
  symbolId: string;
  /** English translation for matching user queries */
  englishNames: string[];
}

/**
 * All 32 available food symbols from Alko.fi search API facets
 */
export const FOOD_SYMBOLS: FoodSymbol[] = [
  { name: 'Aperitiivi', symbolId: 'foodSymbol_Aperitiivi', englishNames: ['aperitif', 'appetizer'] },
  { name: 'Blinit', symbolId: 'foodSymbol_Blinit', englishNames: ['blini', 'blinis', 'pancake'] },
  { name: 'Grilliruoka', symbolId: 'foodSymbol_Grilliruoka', englishNames: ['grill', 'grilled', 'bbq', 'barbecue'] },
  { name: 'Itämainen ruoka', symbolId: 'foodSymbol_Itamainen_ruoka', englishNames: ['asian', 'oriental', 'chinese', 'thai', 'vietnamese', 'indian'] },
  { name: 'Kana, kalkkuna', symbolId: 'foodSymbol_Kana_kalkkuna', englishNames: ['chicken', 'turkey', 'poultry'] },
  { name: 'Keitot', symbolId: 'foodSymbol_Keitot', englishNames: ['soup', 'soups', 'stew'] },
  { name: 'Lammas', symbolId: 'foodSymbol_Lammas', englishNames: ['lamb', 'mutton'] },
  { name: 'Makea jälkiruoka', symbolId: 'foodSymbol_Makea_jalkiruoka', englishNames: ['dessert', 'sweet', 'cake', 'pastry'] },
  { name: 'Maksa', symbolId: 'foodSymbol_Maksa', englishNames: ['liver', 'pate', 'foie gras'] },
  { name: 'Marjat ja hedelmät', symbolId: 'foodSymbol_Marjat_ja_hedelmat', englishNames: ['berries', 'fruits', 'fruit'] },
  { name: 'Mausteiset ja lihaisat makkarat', symbolId: 'foodSymbol_Mausteiset_ja_lihaisat_makkarat', englishNames: ['spicy sausage', 'chorizo', 'salami'] },
  { name: 'Miedot juustot', symbolId: 'foodSymbol_Miedot_juustot', englishNames: ['mild cheese', 'soft cheese', 'brie', 'camembert', 'mozzarella'] },
  { name: 'Miedot makkarat', symbolId: 'foodSymbol_Miedot_makkarat', englishNames: ['mild sausage', 'frankfurter', 'hot dog'] },
  { name: 'Nauta', symbolId: 'foodSymbol_Nauta', englishNames: ['beef', 'steak', 'cattle'] },
  { name: 'Noutopöytä', symbolId: 'foodSymbol_Noutopoyta', englishNames: ['buffet', 'smorgasbord'] },
  { name: 'Pasta ja pizza', symbolId: 'foodSymbol_Pasta_ja_pizza', englishNames: ['pasta', 'pizza', 'italian'] },
  { name: 'Pataruoka', symbolId: 'foodSymbol_Pataruoka', englishNames: ['casserole', 'pot roast'] },
  { name: 'Pikkusuolaiset', symbolId: 'foodSymbol_Pikkusuolaiset', englishNames: ['snacks', 'appetizers', 'tapas', 'antipasti', 'mezze', 'finger food', 'small plates'] },
  { name: 'Porsas', symbolId: 'foodSymbol_Porsas', englishNames: ['pork', 'pig', 'ham', 'bacon'] },
  { name: 'Rasvainen kala', symbolId: 'foodSymbol_Rasvainen_kala', englishNames: ['oily fish', 'fatty fish', 'salmon', 'mackerel', 'tuna', 'sardine'] },
  { name: 'Riista', symbolId: 'foodSymbol_Riista', englishNames: ['game', 'venison', 'wild boar', 'elk', 'moose', 'reindeer'] },
  { name: 'Riistalinnut', symbolId: 'foodSymbol_Riistalinnut', englishNames: ['game birds', 'pheasant', 'duck', 'goose', 'quail'] },
  { name: 'Salaatit, kasvisruoka', symbolId: 'foodSymbol_Salaatit_kasvisruoka', englishNames: ['salad', 'vegetarian', 'vegan', 'vegetables'] },
  { name: 'Seurustelujuoma', symbolId: 'foodSymbol_Seurustelujuoma', englishNames: ['social', 'party', 'casual', 'sipping', 'digestif', 'nightcap'] },
  { name: 'Sienet', symbolId: 'foodSymbol_Sienet', englishNames: ['mushroom', 'mushrooms', 'truffle'] },
  { name: 'Simpukat ja osterit', symbolId: 'foodSymbol_Simpukat_ja_osterit', englishNames: ['mussels', 'oysters', 'clams', 'shellfish'] },
  { name: 'Suklaaherkut', symbolId: 'foodSymbol_Suklaaherkut', englishNames: ['chocolate', 'chocolate dessert', 'cocoa'] },
  { name: 'Sushi', symbolId: 'foodSymbol_Sushi', englishNames: ['sushi', 'sashimi', 'japanese'] },
  { name: 'Tulinen ruoka', symbolId: 'foodSymbol_Tulinen_ruoka', englishNames: ['spicy', 'hot', 'chili', 'curry'] },
  { name: 'Vähärasvainen kala', symbolId: 'foodSymbol_Vaharasvainen_kala', englishNames: ['white fish', 'lean fish', 'cod', 'halibut', 'sea bass', 'pike'] },
  { name: 'Voimakkaat juustot', symbolId: 'foodSymbol_Voimakkaat_juustot', englishNames: ['strong cheese', 'blue cheese', 'aged cheese', 'parmesan', 'gorgonzola', 'roquefort'] },
  { name: 'Äyriäiset', symbolId: 'foodSymbol_Ayriaiset', englishNames: ['seafood', 'shrimp', 'prawn', 'lobster', 'crab', 'crayfish'] },
];

const FOOD_SYMBOL_BY_ID = new Map<string, FoodSymbol>(
  FOOD_SYMBOLS.map((s) => [s.symbolId, s])
);

/**
 * Resolve an Alko API foodSymbolId (e.g., "foodSymbol_Miedot_juustot")
 * to its Finnish display name (e.g., "Miedot juustot").
 */
export function getFoodSymbolName(symbolId: string): string {
  const known = FOOD_SYMBOL_BY_ID.get(symbolId);
  if (known) {
    return known.name;
  }
  return symbolId
    .replace(/^foodSymbol_/, '')
    .replace(/_/g, ' ')
    .trim();
}

/**
 * Find a food symbol matching the user's query
 * Matches against Finnish names and English translations
 */
export function findFoodSymbol(query: string): FoodSymbol | null {
  const queryLower = query.toLowerCase().trim();

  // Empty query returns null
  if (!queryLower) return null;

  // 1. Exact Finnish match
  const exactFinnish = FOOD_SYMBOLS.find(
    (s) => s.name.toLowerCase() === queryLower
  );
  if (exactFinnish) return exactFinnish;

  // 2. Exact symbolId match
  const exactId = FOOD_SYMBOLS.find(
    (s) => s.symbolId.toLowerCase() === queryLower
  );
  if (exactId) return exactId;

  // 3. Partial Finnish match
  const partialFinnish = FOOD_SYMBOLS.find(
    (s) => s.name.toLowerCase().includes(queryLower) || queryLower.includes(s.name.toLowerCase())
  );
  if (partialFinnish) return partialFinnish;

  // 4. Exact English match (e.g., "spicy" -> Tulinen ruoka instead of "spicy sausage")
  for (const symbol of FOOD_SYMBOLS) {
    if (symbol.englishNames.includes(queryLower)) {
      return symbol;
    }
  }

  // 5. Partial English match
  for (const symbol of FOOD_SYMBOLS) {
    for (const eng of symbol.englishNames) {
      if (queryLower.includes(eng) || eng.includes(queryLower)) {
        return symbol;
      }
    }
  }

  return null;
}
