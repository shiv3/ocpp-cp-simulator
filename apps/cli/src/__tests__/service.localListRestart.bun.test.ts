import { describe, expect, it } from "bun:test";
import { BunSqliteDatabase } from "@ocpp-cp-simulator/core/cp/infrastructure/persistence/BunSqliteDatabase";
import type { LocalAuthListManager } from "@ocpp-cp-simulator/core/cp/domain/auth/LocalAuthList";
import { CLIChargePointService } from "../service";
import { testCpInit } from "./testCpInit";

/** The local authorization list, with its version, stays across a daemon
 *  restart: a second service over the same database. Nothing here connects. */
const INIT = testCpInit({ cpId: "list-cp" });
const LIMITS = { localAuthListMaxLength: 100, sendLocalListMaxLength: 50 };

const listOf = (service: CLIChargePointService): LocalAuthListManager =>
  (
    service as unknown as {
      _chargePoint: { localAuthListManager: LocalAuthListManager };
    }
  )._chargePoint.localAuthListManager;

describe("the local authorization list across a daemon restart", () => {
  it("comes back with its entries and its version", () => {
    const db = BunSqliteDatabase.open(":memory:");
    const first = new CLIChargePointService(INIT, db);
    expect(listOf(first).getVersion()).toBe(0);
    listOf(first).applyFull(
      12,
      [{ idTag: "TAG-1", idTagInfo: { status: "Accepted" } }],
      LIMITS,
    );

    const second = new CLIChargePointService(INIT, db);
    expect(listOf(second).getVersion()).toBe(12);
    expect(listOf(second).getEntry("tag-1")?.status).toBe("Accepted");
    expect(listOf(second).applyDifferential(12, [], LIMITS)).toBe(
      "VersionMismatch",
    );
  });

  it("is not there on a daemon without a state database", () => {
    const first = new CLIChargePointService(INIT);
    listOf(first).applyFull(3, [], LIMITS);
    expect(listOf(new CLIChargePointService(INIT)).getVersion()).toBe(0);
  });
});
