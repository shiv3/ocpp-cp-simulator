import { describe, expect, it } from "vitest";
import {
  CHARGING_SESSION_OUTCOMES,
  MAX_SESSIONS_PER_CP,
} from "../chargingSession";
import { OCPPStatus } from "../connectorStatus";
import {
  DIAGNOSTICS_STATUSES,
  FIRMWARE_STATUSES,
  FIRMWARE_STATUSES_V16,
  UPLOAD_LOG_STATUSES,
  isOneOf,
} from "../firmwareLogStatus";
import { idTokenKey } from "../idTokenKey";
import {
  DEFAULT_ID_TOKEN_TYPE,
  ID_TOKEN_TYPE_VALUES,
  ID_TOKEN_TYPE_VALUES_V201,
  ID_TOKEN_TYPE_VALUES_V21_ONLY,
  METER_READING_CONTEXTS,
  STOP_REASONS,
  STOP_TRANSACTION_REASON_VALUES,
  TRANSACTION_CHARGING_STATE_VALUES,
  TRANSACTION_EVENT_TRIGGER_REASON_VALUES,
  TRANSACTION_STOPPED_REASON_VALUES,
} from "../transactionVocabulary";
import {
  TIMELINE_DEFAULT_CAPACITY,
  TIMELINE_FORMAT_VERSION,
  TIMELINE_KINDS,
} from "../timeline";

const unique = (values: readonly string[]): boolean =>
  new Set(values).size === values.length;

describe("idTokenKey", () => {
  it("folds ASCII letters to lower case", () => {
    expect(idTokenKey("ABC123")).toBe("abc123");
    expect(idTokenKey("AbCdEfGhIjKlMnOpQrStUvWxYz")).toBe(
      "abcdefghijklmnopqrstuvwxyz",
    );
  });
  it("leaves digits, punctuation and lower case alone", () => {
    expect(idTokenKey("a-b_c.1:2")).toBe("a-b_c.1:2");
    expect(idTokenKey("")).toBe("");
  });
  it("does not fold non-ASCII letters (no locale or Unicode rules)", () => {
    expect(idTokenKey("ÄÖÜ")).toBe("ÄÖÜ");
    expect(idTokenKey("İSTANBUL")).toBe("İstanbul");
    expect(idTokenKey("ＡＢＣ")).toBe("ＡＢＣ");
  });
  it("makes two spellings of one identifier equal", () => {
    expect(idTokenKey("Tag-Ab")).toBe(idTokenKey("tAG-aB"));
  });
});

describe("OCPPStatus", () => {
  it("has the nine OCPP 1.6 connector statuses, each spelled as its name", () => {
    const names = Object.keys(OCPPStatus);
    expect(names).toHaveLength(9);
    for (const name of names) {
      expect(OCPPStatus[name as keyof typeof OCPPStatus]).toBe(name);
    }
    expect(names).toContain("SuspendedEVSE");
    expect(names).toContain("Faulted");
  });
});

describe("firmware, log and diagnostics statuses", () => {
  it("have no duplicates", () => {
    expect(unique(FIRMWARE_STATUSES)).toBe(true);
    expect(unique(UPLOAD_LOG_STATUSES)).toBe(true);
    expect(unique(DIAGNOSTICS_STATUSES)).toBe(true);
  });
  it("plain 1.6 firmware statuses are the first seven of the full set", () => {
    expect([...FIRMWARE_STATUSES_V16]).toEqual([
      "Downloaded",
      "DownloadFailed",
      "Downloading",
      "Idle",
      "InstallationFailed",
      "Installing",
      "Installed",
    ]);
    for (const s of FIRMWARE_STATUSES_V16) {
      expect(FIRMWARE_STATUSES).toContain(s);
    }
  });
  it("the log set has AcceptedCanceled and the diagnostics set does not", () => {
    expect(UPLOAD_LOG_STATUSES).toContain("AcceptedCanceled");
    expect(DIAGNOSTICS_STATUSES as readonly string[]).not.toContain(
      "AcceptedCanceled",
    );
  });
  it("isOneOf narrows only strings of the list", () => {
    expect(isOneOf("Idle", FIRMWARE_STATUSES)).toBe(true);
    expect(isOneOf("idle", FIRMWARE_STATUSES)).toBe(false);
    expect(isOneOf("Uploaded", FIRMWARE_STATUSES)).toBe(false);
    expect(isOneOf(1, FIRMWARE_STATUSES)).toBe(false);
    expect(isOneOf(undefined, FIRMWARE_STATUSES)).toBe(false);
    expect(isOneOf(null, FIRMWARE_STATUSES)).toBe(false);
    expect(isOneOf("Idle", [])).toBe(false);
  });
});

describe("transaction vocabularies", () => {
  it("1.6 stop reasons are the eleven of section 7.36", () => {
    expect(STOP_TRANSACTION_REASON_VALUES).toHaveLength(11);
    expect(unique(STOP_TRANSACTION_REASON_VALUES)).toBe(true);
  });
  it("2.0.1 stopped reasons have no duplicates", () => {
    expect(unique(TRANSACTION_STOPPED_REASON_VALUES)).toBe(true);
  });
  it("STOP_REASONS is the de-duplicated union of both, in 1.6 order first", () => {
    expect(unique(STOP_REASONS)).toBe(true);
    for (const r of [
      ...STOP_TRANSACTION_REASON_VALUES,
      ...TRANSACTION_STOPPED_REASON_VALUES,
    ]) {
      expect(STOP_REASONS).toContain(r);
    }
    expect([...STOP_REASONS].slice(0, 11)).toEqual([
      ...STOP_TRANSACTION_REASON_VALUES,
    ]);
    expect(STOP_REASONS.length).toBe(
      new Set([
        ...STOP_TRANSACTION_REASON_VALUES,
        ...TRANSACTION_STOPPED_REASON_VALUES,
      ]).size,
    );
  });
  it("trigger reasons, charging states and reading contexts have no duplicates", () => {
    expect(unique(TRANSACTION_EVENT_TRIGGER_REASON_VALUES)).toBe(true);
    expect(unique(TRANSACTION_CHARGING_STATE_VALUES)).toBe(true);
    expect(unique(METER_READING_CONTEXTS)).toBe(true);
  });
  it("charging states are the four 2.0.1 ones plus Idle", () => {
    expect([...TRANSACTION_CHARGING_STATE_VALUES].sort()).toEqual(
      [
        "Charging",
        "EVConnected",
        "Idle",
        "SuspendedEV",
        "SuspendedEVSE",
      ].sort(),
    );
  });
  it("reading contexts spell the dotted names", () => {
    expect(METER_READING_CONTEXTS).toContain("Sample.Periodic");
    expect(METER_READING_CONTEXTS).toContain("Transaction.End");
  });
});

describe("id token types", () => {
  it("the full list is the 2.0.1 values then the 2.1-only ones", () => {
    expect([...ID_TOKEN_TYPE_VALUES]).toEqual([
      ...ID_TOKEN_TYPE_VALUES_V201,
      ...ID_TOKEN_TYPE_VALUES_V21_ONLY,
    ]);
    expect(unique(ID_TOKEN_TYPE_VALUES)).toBe(true);
  });
  it("2.1-only values are not 2.0.1 values", () => {
    for (const v of ID_TOKEN_TYPE_VALUES_V21_ONLY) {
      expect(ID_TOKEN_TYPE_VALUES_V201 as readonly string[]).not.toContain(v);
    }
  });
  it("the default type is valid on both editions", () => {
    expect(ID_TOKEN_TYPE_VALUES_V201).toContain(DEFAULT_ID_TOKEN_TYPE);
  });
});

describe("session and timeline vocabularies", () => {
  it("session outcomes", () => {
    expect([...CHARGING_SESSION_OUTCOMES]).toEqual([
      "active",
      "completed",
      "interrupted",
      "failed",
    ]);
    expect(MAX_SESSIONS_PER_CP).toBeGreaterThan(0);
  });
  it("timeline kinds are unique snake_case words", () => {
    expect(unique(TIMELINE_KINDS)).toBe(true);
    for (const kind of TIMELINE_KINDS) {
      expect(kind).toMatch(/^[a-z]+(_[a-z]+)*$/);
    }
  });
  it("the timeline format version is major.minor", () => {
    expect(TIMELINE_FORMAT_VERSION).toMatch(/^\d+\.\d+$/);
    expect(TIMELINE_DEFAULT_CAPACITY).toBeGreaterThan(0);
  });
});
