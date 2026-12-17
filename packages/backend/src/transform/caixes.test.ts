import { calcularCaixes } from '@dpages/shared';
import { describe, expect, it } from 'vitest';

describe('calcularCaixes (punt 61)', () => {
  it.each([
    [0.001, 0, 1],
    [7.999, 0, 1],
    [8, 1, 0],
    [20, 1, 0],
    [20.001, 1, 1],
    [22, 1, 1],
    [27.999, 1, 1],
    [28, 2, 0],
    [40, 2, 0],
    [45, 2, 1],
    [169.5, 9, 0],
    // Soma amb decimals binaris (20.000000000000004): segueixen sent 20 kg.
    [20.000000000000004, 1, 0],
  ])('%d kg → %d grans i %d petites', (kg, grans, petites) => {
    expect(calcularCaixes(kg)).toEqual({ grans, petites });
  });

  it.each([0, -1, Number.NaN, Infinity])('%d kg → sense càlcul', (kg) => {
    expect(calcularCaixes(kg)).toBeNull();
  });
});
