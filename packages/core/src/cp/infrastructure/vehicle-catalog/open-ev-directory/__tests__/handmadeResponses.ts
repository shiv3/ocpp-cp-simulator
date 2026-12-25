/**
 * Hand-made Open EV Directory answers for the import tests (#458). Invented
 * values for an invented vehicle, written to the shape of the public API
 * (`GET /v1/variants/{id}` and `/charging-curves`, read 2026-12-24); no
 * catalog data is copied here.
 */
export const HANDMADE_LICENSE = {
  id: "CC0-1.0",
  name: "Creative Commons Zero v1.0 Universal",
  url: "https://creativecommons.org/publicdomain/zero/1.0/",
  copyrightNotice: "No rights reserved",
  attribution: "Hand-made test record",
  shareAlike: false,
};

export const SHARE_ALIKE_LICENSE = {
  id: "CC-BY-SA-4.0",
  name: "Creative Commons Attribution-ShareAlike 4.0 International",
  url: "https://creativecommons.org/licenses/by-sa/4.0/",
  copyrightNotice: "Test authors",
  attribution: "Hand-made share-alike test record",
  shareAlike: true,
};

export function handmadeVariant() {
  return {
    id: "var_demo0001",
    formerIds: [],
    name: "Demo EV Long Range",
    datasetVersion: "sha256:0000000000000001",
    make: { id: "example-motors", name: "Example Motors" },
    model: { id: "example-motors--demo-ev", name: "Demo EV" },
    sourceRecords: [
      {
        key: "alpha:demo-ev-lr",
        sourceId: "alpha",
        externalId: "demo-ev-lr",
        makeName: "Example Motors",
        modelName: "Demo EV",
        variantName: "Long Range",
        vehicleType: null,
        year: 2025,
        yearKind: "MODEL_YEAR",
        markets: ["XX"],
        specifications: {
          usableBatteryKwh: 60,
          grossBatteryKwh: 64,
          acMaxKw: 11,
          acPhases: 3,
          dcMaxKw: 120,
          chargingVoltage: null,
          acConnectors: ["IEC_62196_T2"],
          dcConnectors: ["IEC_62196_T2_COMBO"],
        },
        sourceUrl: "https://example.test/alpha/demo-ev-lr",
        license: SHARE_ALIKE_LICENSE,
        links: { self: "/ignored" },
      },
      {
        key: "beta:42",
        sourceId: "beta",
        makeName: "Example Motors",
        modelName: "Demo EV",
        variantName: "LR",
        year: null,
        specifications: {
          usableBatteryKwh: null,
          acMaxKw: 7.4,
          acPhases: 1,
          dcMaxKw: null,
          acConnectors: ["IEC_62196_T2"],
          dcConnectors: [],
        },
        sourceUrl: null,
        license: HANDMADE_LICENSE,
      },
    ],
    chargingCurves: [],
    licenses: [SHARE_ALIKE_LICENSE, HANDMADE_LICENSE],
    links: { self: "/v1/variants/var_demo0001" },
  };
}

export function handmadeCurves() {
  return {
    variantId: "var_demo0001",
    items: [
      {
        id: "crv_alpha01",
        variantId: "var_demo0001",
        sourceId: "alpha",
        sourceRecord: { key: "alpha:demo-ev-lr", externalId: "demo-ev-lr" },
        chargingType: "DC",
        quality: "ESTIMATED",
        originalQuality: "template",
        qualityBasis: "Hand-made template curve",
        units: { soc: "percent", power: "kW" },
        points: [
          { socPercent: 0, powerKw: 100 },
          { socPercent: 50, powerKw: 120 },
          { socPercent: 100, powerKw: 20 },
        ],
        measurementConditions: null,
        observations: [],
        provenance: { revision: "r1" },
        license: SHARE_ALIKE_LICENSE,
        datasetVersion: "sha256:0000000000000001",
      },
      {
        id: "crv_beta01",
        sourceId: "beta",
        sourceRecord: { key: "beta:42" },
        quality: "MEASURED",
        originalQuality: "measured",
        qualityBasis: "Hand-made measured curve",
        points: [
          { socPercent: 10, powerKw: 50 },
          { socPercent: 80, powerKw: 30 },
        ],
        observations: ["STARTS_ABOVE_ZERO_SOC"],
        license: HANDMADE_LICENSE,
        datasetVersion: null,
      },
    ],
    links: { self: "/v1/variants/var_demo0001/charging-curves" },
  };
}
