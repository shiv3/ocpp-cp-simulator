import type {
  BehaviorContext,
  JsonValue,
} from "@ocpp-cp-simulator/contracts/behavior";
import type { ChargePoint } from "../../../domain/charge-point/ChargePoint";

/**
 * What the simulated firmware updates (`default.firmware`,
 * `default.signedFirmware`) do when the connection drops. No rule of OCPP 1.6
 * (§4.5, §5.19), the 1.6 security whitepaper or 2.x L01 ends an update with
 * the connection: the station downloads and installs on its own. So the
 * default is to go on. The other two readings stay available for tests of a
 * CSMS that has to cope with them.
 */
export const ON_CONNECTION_LOSS_PARAM = {
  type: "string",
  enum: ["continue", "stop", "restart"],
  title: "On connection loss",
  description:
    "What a lost connection does to a running update. continue (default): the update goes on while offline, and what it would have reported is sent once, as the present status, after the connection (and the boot, if there is one) is settled. stop: the update ends for good at the loss, with no further status. restart: at the first step after the loss the update starts again from the download. A reboot or a power loss of the station ends the update whatever this says",
} as const;

export type OnConnectionLoss = "continue" | "stop" | "restart";

/** Thrown by {@link OutageWatch.check} to start the update again from the download. */
export class RestartDownload extends Error {
  constructor() {
    super("The connection was lost; the update starts again");
    this.name = "RestartDownload";
  }
}

export interface OutageWatch {
  /** Throws {@link RestartDownload} when the link dropped since the last check (mode `restart`). */
  check(): void;
  /** Forget a loss: the update is not downloading yet. */
  clear(): void;
  /** Stop watching. */
  stop(): void;
}

export function watchLinkLoss(
  cp: ChargePoint,
  params: Readonly<Record<string, JsonValue>>,
): OutageWatch {
  let lost = false;
  const off =
    params.onConnectionLoss === "restart"
      ? cp.events.on("disconnected", () => {
          lost = true;
        })
      : (): void => undefined;
  return {
    check() {
      if (!lost) return;
      lost = false;
      throw new RestartDownload();
    },
    clear() {
      lost = false;
    },
    stop: off,
  };
}

/**
 * Sends the statuses of an update. While the station is offline nothing is
 * sent: OCPP 1.6 §3.5 leaves queueing to transaction-related messages, and
 * lets the station skip historical status events (it says the Charge Point
 * SHOULD NOT send StatusNotification for them, only its current status). A
 * firmware status is not transaction related, so the simulator keeps only the
 * newest one and sends it once the connection is back and the boot (if the
 * station boots again) is accepted: the CSMS gets the present status, not a
 * burst of old ones.
 */
export interface StatusReporter {
  report(status: string): void;
  /**
   * The update ended. A status still waiting for the connection stays
   * pending and goes out after it when `keepPending` (the update ran to its
   * end), and is dropped when it was cut off.
   */
  finish(keepPending: boolean): void;
}

export function statusReporter(
  cp: ChargePoint,
  /** While the behavior runs (`ctx.notify`). */
  send: (status: string) => void,
  /** After it ended, with a status still pending (the context is gone). */
  sendLate: (status: string) => void,
): StatusReporter {
  // Offline from a lost connection until the station is back (the boot
  // accepted, or the link resumed without a boot). A station that was never
  // connected (a bare unit under test) is not "offline" here: it sends as it
  // always did.
  let offline = false;
  let pending: string | undefined;
  let finished = false;
  const back = (): void => {
    offline = false;
    if (pending === undefined) {
      if (finished) unsubscribe();
      return;
    }
    const status = pending;
    pending = undefined;
    if (finished) unsubscribe();
    (finished ? sendLate : send)(status);
  };
  const offs = [
    cp.events.on("disconnected", () => {
      offline = true;
    }),
    cp.events.on("bootNotificationResult", (result) => {
      if (result.status === "Accepted") back();
    }),
    cp.events.on("reconnectResumed", back),
  ];
  const unsubscribe = (): void => {
    for (const off of offs) off();
  };
  return {
    report(status) {
      if (offline) {
        pending = status;
        return;
      }
      send(status);
    },
    finish(keepPending) {
      finished = true;
      if (!keepPending) pending = undefined;
      if (pending === undefined) unsubscribe();
    },
  };
}

/** The `onConnectionLoss` of a context, defaulting to `continue`. */
export function onConnectionLoss(ctx: BehaviorContext): OnConnectionLoss {
  const mode = ctx.params.onConnectionLoss;
  return mode === "stop" || mode === "restart" ? mode : "continue";
}

/**
 * Mode `restart`: the download starts again once the station is back (the
 * connection is open and the boot, if it boots again, is accepted), so the
 * CSMS sees the new Downloading.
 */
export async function waitUntilBack(
  cp: ChargePoint,
  ctx: BehaviorContext,
): Promise<void> {
  const back = (): boolean =>
    cp.isOnline() && (cp.isSoapChargePoint() || cp.bootAccepted);
  while (!back()) await ctx.sleep(1000);
}
