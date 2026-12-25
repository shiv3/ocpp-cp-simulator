/**
 * Hand-made OECS documents for the importer tests (#331). Invented products
 * written to the OECS 2.1.0 schema (github.com/ChargePi/oecs, schema/2.1.0,
 * read 2026-12-24); nothing is copied from the upstream examples.
 */
export function acWallbox(): Record<string, unknown> {
  return {
    $schema: "https://oecs.dev/schema/2.1.0/charger.schema.json",
    version: "2.1.0",
    manufacturer: { name: "Testbox", country: "XX" },
    model: {
      name: "TB-11",
      partNumber: "TB-11-1P",
      type: "AC",
      level: "Level 2",
    },
    hardware: {
      housing: { formFactor: "wall-mounted", ingressProtection: "IP54" },
      electrical: {
        input: { phases: 3 },
        output: { maxPower: { value: 11, unit: "kW" } },
      },
      connectors: [
        {
          label: "Socket",
          type: "Type2_Mennekes",
          currentType: "AC",
          phases: 3,
          maxPower: { value: 11000, unit: "W" },
        },
      ],
      meter: { integrated: true, manufacturer: "MeterCo", model: "M1" },
    },
    software: {
      firmware: { currentVersion: "3.2.0" },
      protocols: [
        {
          name: "OCPP",
          version: "1.6",
          transport: ["websocket/json"],
          securityProfile: "2",
          profiles: ["Core", "SmartCharging"],
          configuration: [
            {
              key: "HeartbeatInterval",
              dataType: "integer",
              defaultValue: 600,
            },
          ],
        },
        { name: "IEC61851", version: "2017" },
      ],
    },
    pricing: { pricingModel: "enquiry" },
    metadata: {
      document: {
        createdBy: "Test authors",
        updatedAt: "2026-12-01T00:00:00Z",
      },
    },
  };
}

export function dcTwin(): Record<string, unknown> {
  return {
    version: "2.0.0",
    manufacturer: { name: "Rapidtest" },
    model: { name: "RT-120", type: "DC", level: "DC Fast" },
    hardware: {
      electrical: {
        output: {
          maxPower: { value: 120, unit: "kW" },
          simultaneousChargingSupported: true,
          dynamicPowerSharing: true,
        },
      },
      // Listed CHAdeMO first: the importer orders by type, not array order.
      connectors: [
        {
          label: "B",
          type: "CHAdeMO",
          currentType: "DC",
          maxPower: { value: 50, unit: "kW" },
        },
        {
          label: "A",
          type: "CCS2_Combo2",
          currentType: "DC",
          maxPower: { value: 120, unit: "kW" },
        },
      ],
    },
    software: {
      protocols: [
        { name: "OCPP", version: "2.0.1", transport: ["websocket/json"] },
      ],
    },
  };
}
