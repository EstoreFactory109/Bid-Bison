import { describe, expect, it } from "vitest";
import { strategyTitle, withDisplayNames } from "../../modules/pages/ai-strategies/lib/strategy-names";

const presets = [
  { key: "maintain", name: "Maintain ACoS, Set the Cruise Control" },
  { key: "reduce", name: "Reduce ACoS, Tighten the Belt" },
];
const cl = (n: number) => Object.fromEntries(Array.from({ length: n }, (_, i) => [`c${i}`, `C${i}`]));

describe("strategyTitle", () => {
  it("shows the real campaign count", () => {
    expect(strategyTitle("X · 1 campaign", 2)).toBe("X · 2 campaigns");
    expect(strategyTitle("My plan", 2)).toBe("My plan");
  });
});

describe("withDisplayNames", () => {
  it("tells two strategies of one preset apart by id (That Mouse)", () => {
    const rows = withDisplayNames([
      { id: 9, name: "Maintain ACoS - Set the Cruise Control · 100 campaigns", preset_key: "maintain", preset_name: "Maintain ACoS - Set the Cruise Control", campaign_list: cl(100) },
      { id: 10, name: "Maintain ACoS - Set the Cruise Control · 88 campaigns", preset_key: "maintain", preset_name: "Maintain ACoS - Set the Cruise Control", campaign_list: cl(88) },
    ], presets);
    expect(rows.map((r) => r.name)).toEqual([
      "Maintain ACoS, Set the Cruise Control · 100 campaigns (#9)",
      "Maintain ACoS, Set the Cruise Control · 88 campaigns (#10)",
    ]);
  });

  it("shows the old spelling with the preset's current name, so near twins read as one name", () => {
    const rows = withDisplayNames([
      { id: 11, name: "Reduce ACoS - Tighten the Belt · 40 campaigns", preset_key: "reduce", preset_name: "Reduce ACoS - Tighten the Belt", campaign_list: cl(40) },
      { id: 50, name: "Reduce ACoS, Tighten the Belt · 3 campaigns", preset_key: "reduce", preset_name: "Reduce ACoS, Tighten the Belt", campaign_list: cl(3) },
    ], presets);
    expect(rows.map((r) => r.name)).toEqual([
      "Reduce ACoS, Tighten the Belt · 40 campaigns (#11)",
      "Reduce ACoS, Tighten the Belt · 3 campaigns (#50)",
    ]);
  });

  it("leaves unique names alone, numbered ones included", () => {
    const rows = withDisplayNames([
      { id: 1, name: "Maintain ACoS, Set the Cruise Control · 2 campaigns", preset_key: "maintain", preset_name: "Maintain ACoS, Set the Cruise Control", campaign_list: cl(2) },
      { id: 2, name: "Maintain ACoS, Set the Cruise Control 2 · 5 campaigns", preset_key: "maintain", preset_name: "Maintain ACoS, Set the Cruise Control", campaign_list: cl(5) },
    ], presets);
    expect(rows.map((r) => r.name)).toEqual([
      "Maintain ACoS, Set the Cruise Control · 2 campaigns",
      "Maintain ACoS, Set the Cruise Control 2 · 5 campaigns",
    ]);
  });
});
