/** What the station keeps of one CALL it answers: when it is done with it. */
interface ClosableExchange {
  onClosed(listener: () => void): void;
}

/**
 * The CSMS's CALLs that the ocpp-ts session admitted and hands the station
 * (lot 8): the SDK holds each in flight until the station is done with it,
 * which this tells. The station answers as it always did, through its
 * exchange and its own writer; `done` is the exchange leaving `open`
 * (answered, suppressed or abandoned), or, for a CALL that opened no exchange
 * (an interceptor took it, no handler was set), the end of its dispatch.
 */
export class SessionInbound {
  /** The CALL being dispatched, which an exchange may claim. */
  private dispatching: { id: string; claimed: boolean } | undefined;
  /** Each CALL whose exchange is still open, by id: its `done`. */
  private readonly open = new Map<string, () => void>();

  /**
   * Dispatches `raw`, a CALL with the id `messageId`, and settles once done.
   * A throw of `dispatch` settles the CALL and is passed on.
   */
  handle(
    raw: string,
    messageId: string,
    dispatch: (raw: string) => void,
  ): Promise<void> {
    let resolve!: () => void;
    const settled = new Promise<void>((r) => (resolve = r));
    // A CALL whose id is still open (the CSMS reused it) settles the older
    // one: the SDK admitted this one, so it let that one go.
    this.open.get(messageId)?.();
    const done = () => {
      if (this.open.get(messageId) === done) this.open.delete(messageId);
      resolve();
    };
    this.open.set(messageId, done);
    const outer = this.dispatching;
    const current = { id: messageId, claimed: false };
    this.dispatching = current;
    try {
      dispatch(raw);
    } finally {
      this.dispatching = outer;
      if (!current.claimed) done();
    }
    return settled;
  }

  /** The exchange of the CALL `messageId` opened: it tells when it is done. */
  opened(messageId: string, exchange: ClosableExchange): void {
    const current = this.dispatching;
    if (current?.id !== messageId) return;
    const done = this.open.get(messageId);
    if (done === undefined) return;
    current.claimed = true;
    exchange.onClosed(done);
  }

  /** The connection ended: the SDK holds none of them any longer. */
  clear(): void {
    for (const done of [...this.open.values()]) done();
  }
}
