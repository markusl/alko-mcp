/**
 * Alko recipe and content search types (POST /api/content-search)
 */

export type RecipeContentType = 'drinkRecipe' | 'foodRecipe' | 'article';

export interface AlkoRecipe {
  id: string;
  contentType: RecipeContentType;
  locale: string;
  title: string;
  slug: string;
  url: string;
  introduction: string | null;
  ingredients: string[];
  drinkTypes: string[];
  drinkCategories: string[];
  seasons: string[];
  usages: string[];
  diets: string[];
  foodSymbols: string[];
  dishTypes: string[];
  prepTimeMinutes: number | null;
  imageUrl: string | null;
  tags: string[];
}

export interface RecipeSearchResult {
  recipes: AlkoRecipe[];
  total: number;
  locale: string;
}
