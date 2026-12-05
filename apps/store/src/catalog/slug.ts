// URL slugs of the catalog (store-003, D1): `products` has no slug column, so the slug is
// derived from the name plus the number of the productId, unique by construction.

export function slugify(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

/** `Luminária Aurora` + `prd-0007` → `luminaria-aurora-0007`. */
export function productSlug(name: string, productId: string): string {
  const number = productId.replace(/^prd-/, '');
  const base = slugify(name);
  return base === '' ? number : `${base}-${number}`;
}
