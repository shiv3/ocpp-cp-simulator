import { afterEach, describe, expect, it } from "bun:test";
import { cleanUpHookRuns, runHookTemplate as run } from "./hookTemplateRun";

// The hook-driven local-list and reservation templates (#1324). The local list
// ones ask only that the CSMS sends SendLocalList; the reservation ones also
// judge how the CSMS answers what the station reports next.

afterEach(cleanUpHookRuns);

const LOCAL_LIST = [
  "cert201-send-local-list-full-entries",
  "cert201-send-local-list-differential-update",
  "cert201-send-local-list-differential-remove",
  "cert201-send-local-list-full-empty",
] as const;

describe.each(LOCAL_LIST)("%s", (template) => {
  it("passes when the CSMS sends the list", async () => {
    expect((await run(template)).outcome).toBe("PASS");
  }, 40_000);

  it("fails when the CSMS never sends it", async () => {
    expect((await run(template, {}, "true")).outcome).toBe("FAIL");
  }, 40_000);
});

/** Each reservation template and the station messages whose answers it judges. */
const RESERVATIONS = [
  [
    "cert201-reservation-expired",
    ["StatusNotification", "ReservationStatusUpdate"],
  ],
  [
    "cert201-reservation-removed-faulted",
    ["StatusNotification", "ReservationStatusUpdate"],
  ],
] as const;

describe.each(RESERVATIONS)("%s", (template, followUps) => {
  it("passes when the CSMS reserves and answers what follows", async () => {
    expect((await run(template)).outcome).toBe("PASS");
  }, 40_000);

  it.each(followUps)(
    "fails when the CSMS answers %s with a CALLERROR",
    async (action) => {
      expect((await run(template, { failActions: [action] })).outcome).toBe(
        "FAIL",
      );
    },
    40_000,
  );

  it("fails when the CSMS never sends ReserveNow", async () => {
    expect((await run(template, {}, "true")).outcome).toBe("FAIL");
  }, 40_000);
});
