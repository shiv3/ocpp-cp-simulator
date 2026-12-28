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
  private dispatching:
    { id: string; claimed: boolean; done: () => void } | undefined;
  /**
   * Each CALL whose exchange is still open, per session that admitted it:
   * its `done`. A session admits no id it still holds (`stationSession.ts`
   * hands a reused one to the station as before), so one id is one CALL.
   */
  private readonly open = new Map<object, Set<() => void>>();

  /**
   * Dispatches `raw`, a CALL with the id `messageId` that `session` admitted,
   * and settles once done. A throw of `dispatch` settles the CALL and is
   * passed on as the rejection, never thrown: the endpoint middleware sees
   * every failure the same way, and the SDK answers the CALL InternalError.
   */
  handle(
    raw: string,
    messageId: string,
    dispatch: (raw: string) => void,
    session: object,
  ): Promise<void> {
    let resolve!: () => void;
    const settled = new Promise<void>((r) => (resolve = r));
    let calls = this.open.get(session);
    if (calls === undefined) this.open.set(session, (calls = new Set()));
    const held = calls;
    const done = () => {
      held.delete(done);
      if (held.size === 0 && this.open.get(session) === held) {
        this.open.delete(session);
      }
      resolve();
    };
    held.add(done);
    const outer = this.dispatching;
    const current = { id: messageId, claimed: false, done };
    this.dispatching = current;
    try {
      dispatch(raw);
    } catch (error) {
      return Promise.reject(error);
    } finally {
      this.dispatching = outer;
      if (!current.claimed) done();
    }
    return settled;
  }

  /** The exchange of the CALL `messageId` opened: it tells when it is done. */
  opened(messageId: string, exchange: ClosableExchange): void {
    const current = this.dispatching;
    if (current?.id !== messageId || current.claimed) return;
    current.claimed = true;
    exchange.onClosed(current.done);
  }

  /** `session` ended: it holds none of its CALLs any longer. */
  clear(session: object): void {
    for (const done of [...(this.open.get(session) ?? [])]) done();
  }
}
