/**
 * Tarjetas de prueba: cada una provoca un comportamiento de la pasarela.
 * Cualquier otra tarjeta válida (Luhn) se aprueba.
 */
export const SCENARIOS = {
  APPROVE: 'approve',
  DECLINE: 'decline',
  TIMEOUT: 'timeout',
  FLAKY: 'flaky',
  DUPLICATE_WEBHOOK: 'duplicate-webhook',
  /** Cobra, pero el webhook nunca sale: payments lo descubre conciliando. */
  LOST_WEBHOOK: 'lost-webhook',
  /** Cobra bien, pero la devolución posterior falla. */
  REFUND_FAILS: 'refund-fails',
} as const;
export type Scenario = (typeof SCENARIOS)[keyof typeof SCENARIOS];

const TEST_CARDS: Record<string, Scenario> = {
  '4242424242424242': SCENARIOS.APPROVE,
  '4000000000000002': SCENARIOS.DECLINE,
  '4000000000009995': SCENARIOS.TIMEOUT,
  '4000000000000119': SCENARIOS.FLAKY,
  '4000000000003220': SCENARIOS.DUPLICATE_WEBHOOK,
  '4000000000000077': SCENARIOS.LOST_WEBHOOK,
  '4000000000005126': SCENARIOS.REFUND_FAILS,
};

export const scenarioFor = (cardNumber: string): Scenario =>
  TEST_CARDS[cardNumber] ?? SCENARIOS.APPROVE;

/** Algoritmo de Luhn: detecta errores de digitación en números de tarjeta. */
export function passesLuhn(cardNumber: string): boolean {
  if (!/^\d{13,19}$/.test(cardNumber)) {
    return false;
  }
  const digits = cardNumber.split('').map(Number).reverse();
  const sum = digits.reduce((acc, digit, index) => {
    if (index % 2 === 0) return acc + digit;
    const doubled = digit * 2;
    return acc + (doubled > 9 ? doubled - 9 : doubled);
  }, 0);
  return sum % 10 === 0;
}

/** ¿Vence antes de terminar el mes indicado? */
export function isExpired(
  expMonth: number,
  expYear: number,
  now: Date,
): boolean {
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth() + 1;
  return expYear < year || (expYear === year && expMonth < month);
}

export function brandOf(cardNumber: string): string {
  if (cardNumber.startsWith('4')) return 'visa';
  if (/^5[1-5]/.test(cardNumber)) return 'mastercard';
  if (/^3[47]/.test(cardNumber)) return 'amex';
  return 'unknown';
}
