import type { CartLine } from '@bookstore/contracts';

const lineKey = (l: CartLine): string =>
  `${l.bookId}:${l.quantity}:${l.unitPriceCents}`;

/** ¿Mismos libros, cantidades y precios (sin importar el orden)? */
export const sameLines = (
  a: readonly CartLine[],
  b: readonly CartLine[],
): boolean => {
  if (a.length !== b.length) return false;
  const keys = new Set(b.map(lineKey));
  return a.every((l) => keys.has(lineKey(l)));
};
