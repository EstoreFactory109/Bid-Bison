/** AI strategy names: unique per marketplace, the count follows the campaigns, the number stays. */
import { describe, expect, it } from 'vitest';
import {
  strategyBaseOf, strategyNameKey, strategyRenameFor, uniqueStrategyBase, uniqueStrategyName,
} from '../../utils/strategy-name.util.js';

const P = 'Maintain ACoS, Set the Cruise Control';

describe('strategyNameKey', () => {
  it('ignores the old em-dash spelling, commas, hyphens and case', () => {
    expect(strategyNameKey('Reduce ACoS — Tighten the Belt')).toBe(strategyNameKey('Reduce ACoS, Tighten the Belt'));
    expect(strategyNameKey('Reduce ACoS - Tighten the Belt')).toBe(strategyNameKey('reduce acos,  tighten the belt'));
  });
});

describe('strategyBaseOf', () => {
  it('drops the campaign count and a bulk part', () => {
    expect(strategyBaseOf(`${P} · 88 campaigns`)).toBe(P);
    expect(strategyBaseOf(`${P} · 1 campaign`)).toBe(P);
    expect(strategyBaseOf(`${P} · 900 campaigns (part 1/2)`)).toBe(P);
    expect(strategyBaseOf('My own name')).toBe('My own name');
  });
});

describe('uniqueStrategyName', () => {
  it('keeps the plain name when it is free', () => {
    expect(uniqueStrategyName(P, 88, ['Reduce ACoS, Tighten the Belt · 3 campaigns'])).toBe(`${P} · 88 campaigns`);
  });

  it('numbers a second strategy of the same preset (That Mouse: "· 100" and "· 88")', () => {
    expect(uniqueStrategyName(P, 88, [`${P} · 100 campaigns`])).toBe(`${P} 2 · 88 campaigns`);
    expect(uniqueStrategyName(P, 5, [`${P} · 100 campaigns`, `${P} 2 · 88 campaigns`])).toBe(`${P} 3 · 5 campaigns`);
  });

  it('counts the old em-dash spelling as the same name', () => {
    expect(uniqueStrategyName('Reduce ACoS, Tighten the Belt', 4, ['Reduce ACoS — Tighten the Belt · 40 campaigns']))
      .toBe('Reduce ACoS, Tighten the Belt 2 · 4 campaigns');
  });

  it('fills the first free number', () => {
    expect(uniqueStrategyBase(P, [`${P} · 1 campaign`, `${P} 3 · 2 campaigns`])).toBe(`${P} 2`);
  });
});

describe('strategyRenameFor', () => {
  it('keeps the number that made the name unique', () => {
    expect(strategyRenameFor(`${P} 2 · 88 campaigns`, P, 90)).toBe(`${P} 2 · 90 campaigns`);
  });

  it('leaves names the seller chose', () => {
    expect(strategyRenameFor(`${P} extra · 88 campaigns`, P, 90)).toBeUndefined();
  });
});
