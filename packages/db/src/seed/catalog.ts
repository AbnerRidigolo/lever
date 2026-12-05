import {
  PRODUCT_CATEGORIES,
  PRODUCT_ILLUSTRATION_SHAPES,
  productSchema,
  type Product,
  type ProductCategory,
} from '@lever/schemas';

// Deterministic generator of the fictitious catalog (003, plan-base D1). The first 24 products
// reproduce `apps/store/src/catalog/products.json` (same seed, lists and PRNG sequence); the rest
// extend the catalog to 500 products per category. Synthetic data only, no real brands.

export const CATALOG_SEED = 20_261_103;
export const CATALOG_PRODUCTS_PER_CATEGORY = 500;
/** Products per category in the store's original catalog. */
const STORE_PRODUCTS_PER_CATEGORY = 6;

const NOUNS: Record<ProductCategory, readonly string[]> = {
  casa: ['Almofada', 'Manta', 'Vaso', 'Luminária', 'Tapete', 'Quadro', 'Cesto', 'Espelho'],
  cozinha: ['Caneca', 'Panela', 'Tábua', 'Jarra', 'Bule', 'Travessa', 'Fruteira', 'Avental'],
  escritorio: ['Caderno', 'Agenda', 'Organizador', 'Estojo', 'Suporte', 'Porta-lápis', 'Bloco'],
  lazer: ['Mochila', 'Garrafa', 'Rede', 'Toalha', 'Bola', 'Cantil', 'Esteira', 'Lanterna'],
};

const COLLECTIONS = [
  'Aurora',
  'Brisa',
  'Cerrado',
  'Duna',
  'Estrela',
  'Floresta',
  'Maré',
  'Nuvem',
  'Orvalho',
  'Serra',
  'Ipê',
  'Lagoa',
] as const;

/** Model names of the extended catalog: 7 nouns × 12 collections × 8 models ≥ 500 per category. */
const MODELS = ['Mini', 'Duo', 'Plus', 'Max', 'Slim', 'Eco', 'Trio', 'Neo'] as const;

const PHRASES = [
  'feito para durar e combinar com tudo',
  'leve, prático e fácil de limpar',
  'com acabamento artesanal e cores suaves',
  'ideal para presentear ou usar no dia a dia',
  'produzido em pequenos lotes fictícios',
  'com design simples e materiais resistentes',
] as const;

/** mulberry32: small seeded PRNG, the same one the store generator uses. */
function createRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
}

function pick<T>(random: () => number, items: readonly T[]): T {
  const item = items[Math.floor(random() * items.length)];
  if (item === undefined) throw new Error('cannot pick from an empty list');
  return item;
}

function shuffled<T>(random: () => number, items: readonly T[]): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    const a = copy[i] as T;
    copy[i] = copy[j] as T;
    copy[j] = a;
  }
  return copy;
}

function productId(index: number): string {
  return `prd-${String(index).padStart(4, '0')}`;
}

/**
 * Generates the catalog for a seed and validates every product. The original 24 store products
 * come first, in the store's order; the extension follows category by category.
 */
export function generateCatalog(
  seed: number = CATALOG_SEED,
  perCategory: number = CATALOG_PRODUCTS_PER_CATEGORY,
): Product[] {
  if (perCategory < STORE_PRODUCTS_PER_CATEGORY) {
    throw new Error(`perCategory must be at least ${STORE_PRODUCTS_PER_CATEGORY}`);
  }
  const random = createRandom(seed);
  const catalog: Product[] = [];

  const push = (category: ProductCategory, noun: string, name: string, collection: string) => {
    const reais = 19 + Math.floor(random() * 231);
    catalog.push({
      productId: productId(catalog.length + 1),
      name,
      description: `${noun} da linha ${collection}, ${pick(random, PHRASES)}.`,
      category,
      priceCents: reais * 100 + 90,
      active: true,
      display: {
        hue: Math.floor(random() * 360),
        shape: pick(random, PRODUCT_ILLUSTRATION_SHAPES),
      },
    });
  };

  // Same draws, in the same order, as apps/store/src/catalog/generate.ts.
  for (const category of PRODUCT_CATEGORIES) {
    const nouns = shuffled(random, NOUNS[category]).slice(0, STORE_PRODUCTS_PER_CATEGORY);
    const collections = shuffled(random, COLLECTIONS);
    nouns.forEach((noun, index) => {
      const collection = collections[index] ?? pick(random, COLLECTIONS);
      push(category, noun, `${noun} ${collection}`, collection);
    });
  }

  // Extension: names carry a model, so they never clash with the original ones.
  const extra = perCategory - STORE_PRODUCTS_PER_CATEGORY;
  for (const category of PRODUCT_CATEGORIES) {
    const combos = NOUNS[category].flatMap((noun) =>
      COLLECTIONS.flatMap((collection) => MODELS.map((model) => ({ noun, collection, model }))),
    );
    if (combos.length < extra) {
      throw new Error(`not enough distinct names for ${perCategory} products in ${category}`);
    }
    for (const { noun, collection, model } of shuffled(random, combos).slice(0, extra)) {
      push(category, noun, `${noun} ${collection} ${model}`, collection);
    }
  }

  return catalog.map((product) => productSchema.parse(product));
}
