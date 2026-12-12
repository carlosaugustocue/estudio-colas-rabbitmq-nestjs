/**
 * ISBN-13: 13 dígitos cuyo último es un dígito de control. Pesos alternos
 * 1 y 3; la suma total debe ser múltiplo de 10.
 */
export function isValidIsbn13(digits: string): boolean {
  if (!/^\d{13}$/.test(digits)) {
    return false;
  }
  // Ya se comprobó que son 13 dígitos ASCII: split('') es seguro.
  const sum = digits
    .split('')
    .reduce(
      (acc, char, index) => acc + Number(char) * (index % 2 === 0 ? 1 : 3),
      0,
    );
  return sum % 10 === 0;
}

/** Quita guiones y espacios: "978-84-376-0494-7" → "9788437604947". */
export const normalizeIsbn = (raw: string): string => raw.replace(/[\s-]/g, '');
