import { io, type Socket } from "socket.io-client";
import {
  RPC_RATE_PER_SOCKET,
  Semaphore,
  TokenBucket,
  TransactionStarts,
  type StartWaitBudget,
  type TransactionStartOutcome,
} from "../lib.ts";
import { INFLIGHT_PER_SOCKET, RPC_TIMEOUT_MS } from "./context.ts";

interface PooledSocket {
  readonly socket: Socket;
  readonly bucket: TokenBucket;
  readonly sem: Semaphore;
}

export class RpcFailedError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export class SocketPool {
  private readonly pooled: PooledSocket[] = [];
  private rr = 0;

  private constructor(pooled: PooledSocket[]) {
    this.pooled = pooled;
  }

  static async connect(
    daemonUrl: string,
    count: number,
    auth: { username: string; password: string } | null,
  ): Promise<SocketPool> {
    const pooled: PooledSocket[] = [];
    const opened: Socket[] = [];
    try {
      for (let i = 0; i < count; i++) {
        const socket = io(daemonUrl, {
          path: "/socket.io/",
          auth: auth ?? undefined,
          reconnection: true,
        });
        opened.push(socket);
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(
            () => reject(new Error(`socket ${i} did not connect within 10s`)),
            10_000,
          );
          socket.once("connect", () => {
            clearTimeout(timer);
            resolve();
          });
          socket.once("connect_error", (err: Error) => {
            clearTimeout(timer);
            reject(err);
          });
        });
        pooled.push({
          socket,
          bucket: new TokenBucket(RPC_RATE_PER_SOCKET),
          sem: new Semaphore(INFLIGHT_PER_SOCKET),
        });
      }
    } catch (err) {
      // Tear down *everything* opened so far, not just the one that failed.
      // `reconnection: true` means the failing socket keeps retrying on its
      // own timer and the ones that already connected keep their heartbeat
      // timers, so a rejection here would otherwise leave the process alive
      // long after the error was printed.
      for (const socket of opened) {
        socket.removeAllListeners();
        socket.disconnect();
      }
      throw err;
    }
    return new SocketPool(pooled);
  }

  /** Round-robin one pooled socket, gated by its own rate + concurrency
   *  budget. `cpId` is omitted for daemon-level methods (`cp.create_many`,
   *  `cp.delete`, ...). */
  async rpc<T = unknown>(
    method: string,
    params: unknown,
    cpId?: string,
    timeoutMs: number = RPC_TIMEOUT_MS,
  ): Promise<T> {
    // One deadline for the whole call, started here rather than after
    // admission. A call can wait through several token-bucket refills and
    // semaphore permits before it is ever emitted, and timing only the ack
    // meant `RPC_TIMEOUT_MS` bounded the last stage alone — so step setup and
    // the "60 second" cleanup budget could both run far past the number they
    // document, and a documented bound is the contract.
    const deadline = Date.now() + Math.max(1, timeoutMs);
    const p = this.pick();
    await p.bucket.take();
    if (Date.now() >= deadline) {
      throw new RpcFailedError(
        "timeout",
        `${method} timed out waiting for a rate-limit slot`,
      );
    }
    const release = await p.sem.acquire();
    try {
      const remainingMs = deadline - Date.now();
      if (remainingMs <= 0) {
        throw new RpcFailedError(
          "timeout",
          `${method} timed out waiting for an in-flight slot`,
        );
      }
      // Socket.IO **buffers** an emit issued on a disconnected socket and
      // flushes it on reconnect, and our own timer cannot cancel a buffered
      // packet or its ack callback. A timed-out RPC could therefore execute
      // afterwards — a stale `start_transaction` or `stop_transaction`
      // arriving long after the caller handled it as failed, corrupting the
      // cadence and able to confirm a later cycle's waiter. Nothing is emitted
      // on a socket that is not connected: `pick()` prefers a connected one,
      // and if none is connected the call fails here rather than being queued
      // for an unknowable future.
      if (!p.socket.connected) {
        throw new RpcFailedError(
          "disconnected",
          `${method} not sent: no control-plane socket is connected`,
        );
      }
      return await new Promise<T>((resolve, reject) => {
        let settled = false;
        const timer = setTimeout(() => {
          settled = true;
          reject(new RpcFailedError("timeout", `${method} timed out`));
        }, remainingMs);
        p.socket.emit(
          "rpc",
          { cpId, method, params },
          (
            ack:
              | { ok: true; result: T }
              | { ok: false; error: { code: string; message: string } },
          ) => {
            // A late ack for a call already rejected is dropped rather than
            // settling a promise nobody is waiting on any more.
            if (settled) return;
            clearTimeout(timer);
            if (ack.ok) resolve(ack.result);
            else reject(new RpcFailedError(ack.error.code, ack.error.message));
          },
        );
      });
    } finally {
      release();
    }
  }

  /** Round-robin, but skipping sockets that are not connected — a call is
   *  rerouted to a live socket rather than buffered on a dead one. Falls back
   *  to the plain round-robin pick when none is connected, so the caller gets
   *  the explicit `disconnected` failure above. */
  private pick(): PooledSocket {
    for (let i = 0; i < this.pooled.length; i++) {
      const candidate = this.pooled[this.rr++ % this.pooled.length]!;
      if (candidate.socket.connected) return candidate;
    }
    return this.pooled[this.rr++ % this.pooled.length]!;
  }

  /** Whether any pooled socket is currently connected.
   *
   *  socket.io *buffers* an `emit` issued while disconnected rather than
   *  failing it, so an RPC against a dead daemon does not error — it sits in
   *  the buffer until its timeout fires. Cleanup checks this first so a run
   *  whose daemon went away skips the delete sweep outright instead of
   *  spending its whole budget discovering that, one timeout at a time. */
  anyConnected(): boolean {
    return this.pooled.some((p) => p.socket.connected);
  }

  async closeAll(): Promise<void> {
    for (const p of this.pooled) p.socket.disconnect();
  }
}

/** The run's one event socket. It carries two jobs, and the second one is why
 *  it is opened on **both** axes rather than only the active one.
 *
 *  1. Waiting for a charge point's transaction to *actually* start.
 *  2. Observing every accepted boot, so `--heartbeat-interval` can be
 *     reapplied over the value `BootNotification.conf` just installed — see
 *     {@link HeartbeatOverride}. The idle axis drives nothing *but*
 *     heartbeats, so it is the axis where losing the override matters most.
 *
 *  The control-plane `start_transaction` ack says only that the daemon
 *  accepted the call: `CLIChargePointService.startTransaction` does not await
 *  `ChargePoint.startTransaction`, and with `AuthorizeBeforeLocalStart`
 *  (default **true**) that promise is still waiting on `Authorize.conf` when
 *  the ack lands. Timing the hold from the ack therefore made the generated
 *  load a function of CSMS latency — the variable this benchmark exists to
 *  measure. A slow enough authorization made the stop a no-op and left the
 *  transaction active into later cycles.
 *
 *  One dedicated socket, outside the RPC pool so its traffic spends none of
 *  the pool's rate budget, subscribed to the `"*"` scope. `reconnection` is
 *  off on purpose: room membership is per-connection server-side, and
 *  re-subscribing once the fleet is past 10,000 charge points would fail
 *  `subscribeResultSchema`'s `PER_STATION` cap on the snapshot it returns. The
 *  subscribe therefore happens once, before the first charge point exists.
 *
 *  That ordering hides the cap from a run starting on an empty daemon and only
 *  from that run: `captureSubscribeSnapshot` fills the snapshot with the whole
 *  registry whatever scope is asked for, so a daemon that *already* holds more
 *  than 10,000 charge points cannot be subscribed to at all. That is the one case
 *  `--allow-existing` cannot run, and the preflight refuses it by name — see
 *  {@link assertSubscriptionSnapshotFits} — rather than letting the sweep die
 *  in a Zod error here. */
export class FleetWatcher {
  /** The invariants — arm/confirm, and what a lost stream does to a run — live
   *  in `lib.ts` so they can be unit-tested; this class is the socket. */
  private readonly starts = new TransactionStarts();

  private constructor(
    private readonly socket: Socket,
    /** Called once per observed accepted boot, for every charge point on the
     *  daemon — the callee decides which ones are this run's. */
    private readonly onBootAccepted: (cpId: string) => void,
  ) {}

  static async open(
    daemonUrl: string,
    auth: { username: string; password: string } | null,
    onBootAccepted: (cpId: string) => void,
    /** Called once if the event stream is lost, before the abort signal is
     *  raised — so a run that survives the loss can say which rows it
     *  affected. */
    onLost: () => void,
  ): Promise<FleetWatcher> {
    const socket = io(daemonUrl, {
      path: "/socket.io/",
      auth: auth ?? undefined,
      reconnection: false,
    });
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error("event socket did not connect within 10s")),
          10_000,
        );
        socket.once("connect", () => {
          clearTimeout(timer);
          resolve();
        });
        socket.once("connect_error", (err: Error) => {
          clearTimeout(timer);
          reject(err);
        });
      });
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(
          () => reject(new Error("events.subscribe timed out")),
          10_000,
        );
        socket.emit(
          "events.subscribe",
          { scope: "*" },
          (ack: { ok: boolean; error?: { message: string } } | undefined) => {
            clearTimeout(timer);
            if (ack && ack.ok === false) {
              reject(
                new Error(ack.error?.message ?? "events.subscribe failed"),
              );
            } else resolve();
          },
        );
      });
    } catch (err) {
      socket.removeAllListeners();
      socket.disconnect();
      throw err;
    }
    const watcher = new FleetWatcher(socket, onBootAccepted);
    socket.on("event", (envelope: unknown) => watcher.onEvent(envelope));
    // `reconnection` is off, so a drop is terminal: room membership is
    // per-connection server-side and a re-subscribe past 10,000 charge points
    // would fail the ack's `PER_STATION` snapshot anyway.
    //
    // What a drop *costs* is not the same on the two axes, and the run no
    // longer treats it as if it were. On the active axis it is immediate and
    // unconditional: every later cycle burns a full hold on a confirmation
    // that can never arrive, doubling transaction occupancy and collapsing the
    // rest period, so the run aborts rather than printing rows whose load is
    // no longer the load the row claims. On the idle axis nothing waits on a
    // confirmation, so the only thing lost is the heartbeat reapplication —
    // and that costs nothing at all unless a charge point actually reconnects,
    // which the run already measures per row (`ocppcp_ws_reconnects_total`).
    // Aborting there would refuse to produce a number in every case in order
    // to protect the case the `reconnects` column already identifies, and a
    // benchmark that produces a number with a stated caveat is worth more than
    // one that refuses. So the idle axis records the loss and annotates the
    // affected rows; `onLost` is how the caller learns which happened.
    socket.on("disconnect", () => {
      onLost();
      watcher.starts.lose(
        "the event socket dropped, so accepted boots can no longer be " +
          "observed — transaction starts stop being confirmable and " +
          "--heartbeat-interval stops being reapplied over the interval " +
          "BootNotification.conf installs, so the remaining rows would not " +
          "carry the configured load. No table was printed. Re-run against a " +
          "daemon that stays up.",
      );
    });
    return watcher;
  }

  /** The run's abort signal: `promise`, rejecting with a `BenchAbortError` the
   *  moment the event stream is lost. Long waits are raced against it. */
  lost<T>(promise: Promise<T>): Promise<T> {
    return this.starts.lost(promise);
  }

  /** Arm a waiter for `cpId` **before** its `start_transaction` is emitted.
   *  The event arrives on this socket while the ack arrives on a pool socket,
   *  and nothing orders the two — arming after the ack would drop the event
   *  of every fast CSMS and skip every stop. Resolves `false` on timeout. */
  arm(cpId: string, budget: StartWaitBudget): Promise<TransactionStartOutcome> {
    return this.starts.arm(cpId, budget);
  }

  private onEvent(envelope: unknown): void {
    const env = envelope as
      | {
          kind?: string;
          cpId?: string;
          evt?: {
            event?: string;
            data?: { transactionId?: number; status?: string };
          };
        }
      | undefined;
    if (env?.kind !== "cp") return;
    // One event per BootNotification.conf, emitted in the same synchronous
    // frame as the `startHeartbeat(csmsInterval)` an accepted boot runs, so
    // the reapplication issued from this process can only land afterwards.
    // `connected` fires *before* BootNotification.conf and would race it.
    if (env.evt?.event === "boot_notification") {
      if (env.evt.data?.status === "Accepted" && env.cpId !== undefined) {
        this.onBootAccepted(env.cpId);
      }
      return;
    }
    if (env.evt?.event !== "transaction_started") return;
    const cpId = env.cpId;
    const transactionId = env.evt.data?.transactionId;
    if (cpId === undefined || typeof transactionId !== "number") return;
    // Both emissions are forwarded, and `TransactionStarts` decides which one
    // settles the cycle: 1.6 emits `transaction_started` once locally with the
    // placeholder id 0 and again when `StartTransaction.conf` brings the real
    // one. Dropping the second here — as this did — kept a straggling conf
    // from confirming a newer cycle, but also threw away the assigned id, so a
    // conf slower than the hold left the stop sending id 0.
    this.starts.confirm(cpId, transactionId);
  }

  close(): void {
    // Before `disconnect()`, so the handler above sees a tracker that is
    // already closed and does not turn a deliberate teardown into an abort.
    this.starts.close();
    this.socket.removeAllListeners();
    this.socket.disconnect();
  }
}
