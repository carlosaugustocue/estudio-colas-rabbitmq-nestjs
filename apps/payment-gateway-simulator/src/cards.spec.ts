import {
  SCENARIOS,
  brandOf,
  isExpired,
  passesLuhn,
  scenarioFor,
} from './cards.js';

describe('tarjetas de prueba', () => {
  it.each([
    '4242424242424242',
    '4000000000000002',
    '4000000000009995',
    '4000000000000119',
    '4000000000003220',
  ])('%s pasa Luhn', (card) => {
    expect(passesLuhn(card)).toBe(true);
  });

  it('detecta un dígito mal escrito', () => {
    expect(passesLuhn('4242424242424241')).toBe(false);
    expect(passesLuhn('abc')).toBe(false);
  });

  it('asigna el escenario de cada tarjeta y aprueba las demás', () => {
    expect(scenarioFor('4000000000000002')).toBe(SCENARIOS.DECLINE);
    expect(scenarioFor('4000000000003220')).toBe(SCENARIOS.DUPLICATE_WEBHOOK);
    expect(scenarioFor('5555555555554444')).toBe(SCENARIOS.APPROVE);
  });

  it('una tarjeta vence al terminar su mes', () => {
    const now = new Date('2026-06-15T00:00:00Z');
    expect(isExpired(6, 2026, now)).toBe(false);
    expect(isExpired(5, 2026, now)).toBe(true);
    expect(isExpired(1, 2025, now)).toBe(true);
  });

  it('reconoce la franquicia por los primeros dígitos', () => {
    expect(brandOf('4242424242424242')).toBe('visa');
    expect(brandOf('5555555555554444')).toBe('mastercard');
  });
});
