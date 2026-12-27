import type { ChargePoint } from "../../cp/domain/charge-point/ChargePoint";
import { type ChargePointSimulationOptions } from "../../cp/domain/charge-point/ChargePoint";
import type { Database } from "../../cp/domain/persistence/Database";
import { createChargePoint } from "../../cp/infrastructure/charge-point/createChargePoint";
import {
  DefaultBootNotification,
  OCPPStatus,
} from "../../cp/domain/types/OcppTypes";
import { LOOPBACK, tcpPort } from "../bunServe";
import {
  FakeCsms,
  type CsmsResponder,
  type WireFrame,
  type WireVersion,
} from "./FakeCsms";

export const OCPP_VERSION_STRING: Record<WireVersion, string> = {
  "1.6": "OCPP-1.6J",
  "2.0.1": "OCPP-2.0.1",
  "2.1": "OCPP-2.1",
};

export interface RigOptions {
  readonly version: WireVersion;
  readonly connectors?: number;
  readonly responders?: Readonly<Record<string, CsmsResponder>>;
  /** Run before `connect()`, to arm configuration, policies or overrides. */
  readonly beforeConnect?: (cp: ChargePoint) => void;
  /** Transport options of the station (hardware, `chargerCapabilities`). */
  readonly transportOptions?: import("../../cp/domain/charge-point/ChargePoint").ChargePointTransportOptions;
  /** Leave the station unconnected; the case connects it itself. */
  readonly noConnect?: boolean;
  /** A clock and a seed for the station (the behavior test harness). */
  readonly simulation?: ChargePointSimulationOptions;
  /** The station's database (a restart test reopens the same one). */
  readonly database?: Database | null;
  /** Wire the station to the fake CSMS in memory (virtual-time runs). */
  readonly memory?: boolean;
  /** How long traffic must be quiet before a step counts as settled. */
  readonly quietMs?: number;
  /**
   * The budget of the whole case from creation, boot included: every wait
   * and settle stops there with its own message. Keep it under the test
   * timeout, else a stuck case only reports "test timed out" (#874).
   */
  readonly deadlineMs?: number;
}

/**
 * How long a case waits for the first BootNotification. The file runs ~340
 * cases at once on real sockets, so on a loaded machine the handshake of one
 * case can queue behind the others for longer than the 15 s default of a frame
 * wait. The budget stays under the 90 s test timeout so a real hang still
 * fails with the frames seen (#848).
 */
const BOOT_BUDGET_MS = 60_000;

/** A real ChargePoint wired to a fake CSMS, one per golden case. */
export class Rig {
  private sink: ReturnType<typeof Bun.serve> | null = null;
  /** Connection events of the station, timed from creation (diagnostics). */
  private readonly socketEvents: string[] = [];

  private constructor(
    readonly cp: ChargePoint,
    readonly csms: FakeCsms,
    readonly version: WireVersion,
  ) {}

  static async create(options: RigOptions): Promise<Rig> {
    const csms = new FakeCsms({
      version: options.version,
      responders: options.responders,
      ...(options.memory ? { memory: true } : {}),
    });
    if (options.deadlineMs !== undefined) {
      csms.caseDeadline = Date.now() + options.deadlineMs;
    }
    const cp = createChargePoint(
      "CP-GOLDEN",
      DefaultBootNotification,
      options.connectors ?? 1,
      csms.url,
      null,
      null,
      options.database ?? null,
      {},
      [],
      OCPP_VERSION_STRING[options.version],
      // The recorded 1.6 cases predate the 1.6 default of OCPP-J §5.4 (no
      // boot on a reconnect): they run the station that boots at every
      // connect, as many real ones do. A case that wants the default passes
      // `bootOnReconnect: "spec"`.
      {
        ...(options.version === "1.6" ? { bootOnReconnect: "always" } : {}),
        ...options.transportOptions,
      },
      undefined,
      undefined,
      undefined,
      undefined,
      options.simulation ?? {},
    );
    cp.logger.setEnabledTypes();
    const rig = new Rig(cp, csms, options.version);
    const started = Date.now();
    const note = (what: string) =>
      rig.socketEvents.push(`+${Date.now() - started}ms ${what}`);
    cp.events.on("error", ({ error }) => note(`error ${error}`));
    cp.events.on("connected", () => note("connected"));
    cp.events.on("disconnected", () => note("disconnected"));
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- private transport state, diagnostics only
    (cp as any)._webSocket?.observers.on(
      "reconnectScheduled",
      ({ delayMs }: { delayMs: number }) => note(`reconnect in ${delayMs}ms`),
    );
    options.beforeConnect?.(cp);
    if (!options.noConnect) await rig.connectAndBoot();
    return rig;
  }

  get frames(): readonly WireFrame[] {
    return this.csms.frames;
  }

  get is16(): boolean {
    return this.version === "1.6";
  }

  /** connect(), wait for the BootNotification and the status cascade after it. */
  async connectAndBoot(): Promise<void> {
    const from = this.csms.mark();
    this.cp.connect();
    await this.withStation(
      this.csms.waitForFrame(
        (f) => f.dir === "CP>" && f.action === "BootNotification",
        { from, timeoutMs: BOOT_BUDGET_MS },
      ),
    );
    await this.csms.settle();
  }

  /** A failed connection wait also says what the station's socket did. */
  private withStation<T>(wait: Promise<T>): Promise<T> {
    return wait.catch((error: Error) => {
      throw new Error(`${error.message}; station: ${this.socketSummary()}`);
    });
  }

  /** The station side of the connection, for the message of a failed wait. */
  private socketSummary(): string {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- private transport state, diagnostics only
    const ws = (this.cp as any)._webSocket;
    if (!ws) return "no socket";
    return JSON.stringify({
      readyState: ws._ws?.readyState ?? null,
      attempts: ws._reconnectAttempts,
      reconnectArmed: ws._reconnectTimer !== null,
      events: this.socketEvents,
    });
  }

  /**
   * Wait for the station to be back after a dropped connection (the `nth`
   * connection of the run). OCPP 1.6 boots again on every connect; 2.x does
   * not (OCPP-J 2.0.1 §5.4, #702), so the connection itself is what it waits
   * for there.
   */
  reconnected(nth = 2, timeoutMs = 30_000): Promise<void> {
    return this.withStation(this.waitReconnected(nth, timeoutMs));
  }

  private async waitReconnected(nth: number, timeoutMs: number): Promise<void> {
    if (this.is16 && this.cp.bootOnReconnect === "always") {
      await this.csms.waitForCall("BootNotification", { nth, timeoutMs });
      return;
    }
    const deadline = Date.now() + timeoutMs;
    while (this.csms.openCount < nth) {
      if (Date.now() > deadline) {
        throw new Error(`no reconnect #${nth} within ${timeoutMs}ms`);
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    // The server sees the upgrade before the station sees its socket open. The
    // station's resume (status reports, #702) only follows then, so wait for
    // it to be done with the boot step, else a loaded runner lets `settle`
    // return before the first frame of the new connection (#824).
    while (!this.cp.bootAccepted) {
      if (Date.now() > deadline) {
        throw new Error(`reconnect #${nth} not resumed within ${timeoutMs}ms`);
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    this.csms.noteActivity();
  }

  /**
   * Wait until `condition()` holds. It is a condition, not a delay: the case
   * goes on at once when it is true, however slow the machine, and fails with
   * `what` when it never is (#867).
   */
  async until(
    condition: () => boolean,
    what: string,
    timeoutMs = 30_000,
  ): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!condition()) {
      if (Date.now() > deadline) {
        throw new Error(
          `gave up waiting for ${what}; station: ${this.socketSummary()}`,
        );
      }
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }

  /**
   * `stopTransaction`, then wait for the stop to be complete on the wire: the
   * connector is `Available` again (the last StatusNotification of a stop on
   * 1.6 and 2.x), or `Unavailable` when the stop applies a scheduled
   * Inoperative (1.6 §4.9 F8 skips the Available). `settle()` alone can
   * return before the stop's first frame is sent, because its quiet window
   * starts at an older frame (#867).
   */
  async stopAndSettle(connectorId = 1, reason?: string): Promise<void> {
    const from = this.csms.mark();
    this.cp.stopTransaction(connectorId, reason as never);
    await this.csms.waitForFrame(
      (f) => {
        if (f.dir !== "CP>" || f.action !== "StatusNotification") return false;
        const p = f.payload as { status?: string; connectorStatus?: string };
        const status = p.status ?? p.connectorStatus;
        return status === "Available" || status === "Unavailable";
      },
      { from },
    );
    await this.csms.settle();
  }

  /** An HTTP endpoint that accepts every upload with 200, for diagnostics/logs. */
  uploadUrl(): string {
    this.sink ??= Bun.serve({
      port: 0,
      hostname: LOOPBACK,
      fetch: () => new Response("ok", { status: 200 }),
    });
    return `http://${LOOPBACK}:${tcpPort(this.sink)}/upload`;
  }

  plugIn(connectorId = 1): void {
    this.cp.updateConnectorStatus(connectorId, OCPPStatus.Preparing);
  }

  unplug(connectorId = 1): void {
    this.cp.updateConnectorStatus(connectorId, OCPPStatus.Available);
  }

  /** The id the CSMS sees for the running transaction of a connector. */
  transactionId(connectorId = 1): string | number | undefined {
    const tx = this.cp.getConnector(connectorId)?.transaction;
    if (!tx) return undefined;
    return this.is16 ? tx.id : (tx.cpTransactionId ?? tx.id);
  }

  async startLocal(tag = "TAG-1", connectorId = 1): Promise<void> {
    await this.cp.startTransaction(tag, connectorId);
    await this.csms.settle();
  }

  async remoteStart(tag = "TAG-R", connectorId = 1): Promise<WireFrame> {
    const answer = this.is16
      ? await this.csms.call("RemoteStartTransaction", {
          idTag: tag,
          connectorId,
        })
      : await this.csms.call("RequestStartTransaction", {
          idToken: { idToken: tag, type: "ISO14443" },
          remoteStartId: 1,
          evseId: connectorId,
        });
    await this.csms.settle();
    return answer;
  }

  async remoteStop(connectorId = 1): Promise<WireFrame> {
    const id = this.transactionId(connectorId);
    const answer = this.is16
      ? await this.csms.call("RemoteStopTransaction", { transactionId: id })
      : await this.csms.call("RequestStopTransaction", { transactionId: id });
    await this.csms.settle();
    return answer;
  }

  async dispose(): Promise<void> {
    try {
      this.cp.dispose();
    } finally {
      await this.csms.stop();
      if (this.sink) await this.sink.stop(true);
    }
  }
}
