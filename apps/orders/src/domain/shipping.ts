import type { ShippingAddress, ShippingZone } from '@bookstore/contracts';

/** Tarifas de envío (configurables por entorno). */
export interface ShippingRates {
  /** Ciudad de la bodega: los envíos dentro de ella son LOCAL. */
  originCity: string;
  localCents: number;
  nationalCents: number;
}

export interface ShippingQuote {
  zone: ShippingZone;
  cents: number;
}

/** "Bogotá D.C." y "bogota" son la misma ciudad: sin tildes, mayúsculas ni signos. */
export const normalizeCity = (city: string): string =>
  city
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
    // "Bogotá, D.C." → "bogota d c" → "bogota".
    .replace(/\s+d\s?c$/, '');

/** Costo del envío a una dirección: local (misma ciudad que la bodega) o nacional. */
export function shippingFor(
  address: Pick<ShippingAddress, 'city'>,
  rates: ShippingRates,
): ShippingQuote {
  return normalizeCity(address.city) === normalizeCity(rates.originCity)
    ? { zone: 'LOCAL', cents: rates.localCents }
    : { zone: 'NATIONAL', cents: rates.nationalCents };
}
