import type { ChargePointCapabilityProfile } from "../../../domain/charge-point/CapabilityProfile";
// Test-only helpers for bun tests that drive a real ChargePoint against the
// mock CSMS (#348 DataTransfer, #389 expert calls).
import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";
import type { ChargerCapabilities } from "../../../domain/charge-point/ChargerCapabilities";
import type { SimClock } from "../../../shared/clock";
import { createChargePoint } from "../../charge-point/createChargePoint";
import type { Database } from "../../../domain/persistence/Database";
import type { StationTopologyConfig } from "../../../domain/topology/stationTopologyConfig";
import { DefaultBootNotification } from "../../../domain/types/OcppTypes";
import type { MockCsms, OcppFrame } from "./mockCsms";

export const callOf = (action: string) => (frame: OcppFrame) =>
  frame[0] === 2 && frame[2] === action;

export const callsOf = (csms: MockCsms, action: string): OcppFrame[] =>
  csms.received.filter(callOf(action));

export interface StationOptions {
  readonly connectors?: number;
  /** The --state-db database; in-memory state when absent. */
  readonly database?: Database | null;
  /** Static capability profile (#618). */
  readonly capabilityProfile?: ChargePointCapabilityProfile;
  /** What the charger hardware delivers (#327, #608). */
  readonly chargerCapabilities?: ChargerCapabilities;
  /** How the connectors group into EVSEs (#628). */
  readonly topology?: StationTopologyConfig;
  /** The station's clock (a shared simulated one); the platform's when absent. */
  readonly clock?: SimClock;
  /** Legacy 1.6 tests expect a boot at every reconnect: `"always"` unless set. */
  readonly bootOnReconnect?: "spec" | "always" | "never";
}

/** A charge point pointed at `csms`, not connected yet. */
export function stationFor(
  csms: MockCsms,
  id: string,
  version: string,
  options: StationOptions = {},
): ChargePoint {
  const cp = createChargePoint(
    id,
    DefaultBootNotification,
    options.connectors ?? 1,
    csms.url,
    null,
    null,
    options.database ?? null,
    {},
    [],
    version,
    {
      ...(options.capabilityProfile && {
        capabilityProfile: options.capabilityProfile,
      }),
      ...(options.chargerCapabilities && {
        chargerCapabilities: options.chargerCapabilities,
      }),
      ...(options.topology && { topology: options.topology }),
      ...(version.startsWith("OCPP-1.6") && {
        bootOnReconnect: options.bootOnReconnect ?? "always",
      }),
    },
    undefined,
    undefined,
    undefined,
    undefined,
    options.clock ? { clock: options.clock } : {},
  );
  cp.events.on("error", () => undefined);
  return cp;
}

/**
 * A charge point connected to `csms`, its BootNotification answered with
 * `bootStatus`. When Accepted, returns once the boot gate is open: the
 * StatusNotification the station sends next is the sign it is. SOAP
 * stations are returned unconnected.
 */
export async function bootedChargePoint(
  csms: MockCsms,
  id: string,
  version: string,
  options: StationOptions & { bootStatus?: "Accepted" | "Pending" } = {},
): Promise<ChargePoint> {
  const cp = stationFor(csms, id, version, options);
  if (version === "OCPP-1.6S") return cp;
  try {
    cp.connect();
    const boot = await csms.waitForCall("BootNotification");
    const bootStatus = options.bootStatus ?? "Accepted";
    csms.replyCallResult(boot.messageId, {
      status: bootStatus,
      currentTime: "2026-09-17T00:00:00.000Z",
      interval: 300,
    });
    if (bootStatus === "Accepted") {
      await csms.waitForFrame(callOf("StatusNotification"));
    }
  } catch (error) {
    // A boot that failed (timed out) leaves no handle for the caller to
    // clean up: disconnect the half-initialised station here.
    cp.disconnect();
    throw error;
  }
  return cp;
}

/**
 * Answer every CALL but BootNotification and the ones `skip` matches with an
 * empty CALLRESULT, so 1.6's strictly serial CALL queue (#176) keeps moving.
 * Returns the function that stops answering.
 */
export function answerEverythingElse(
  csms: MockCsms,
  skip: readonly string[] | ((frame: OcppFrame) => boolean),
): () => void {
  const skipped =
    typeof skip === "function"
      ? skip
      : (frame: OcppFrame) => skip.includes(frame[2] as string);
  const answered = new Set<string>();
  const tick = setInterval(() => {
    for (const frame of csms.received) {
      if (frame[0] !== 2) continue;
      const id = frame[1] as string;
      if (answered.has(id) || skipped(frame)) continue;
      answered.add(id);
      if (frame[2] === "BootNotification") continue;
      csms.replyCallResult(id, {});
    }
  }, 5);
  return () => clearInterval(tick);
}

/**
 * `ask(action, payload)`: the CSMS sends a CALL and resolves with the payload
 * of the station's CALLRESULT. Ids are numbered, since OCPP-J caps a message
 * id at 36 characters (J16 §4.1.4, P4 §4.1.4). `csms` is read at each call, so
 * a test file may start a new mock CSMS per test.
 */
export function askerFor(csms: () => MockCsms) {
  let count = 0;
  return async (action: string, payload: object): Promise<unknown> => {
    const id = `ask-${++count}`;
    csms().send([2, id, action, payload]);
    return (await csms().waitForFrame((f) => f[0] === 3 && f[1] === id))[2];
  };
}
