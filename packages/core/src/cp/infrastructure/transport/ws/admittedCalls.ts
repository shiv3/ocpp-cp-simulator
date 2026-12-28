/**
 * The CSMS's CALLs a station session lets the SDK admit (lot 8), from the
 * frame that brought each one until the station is done with it.
 *
 * The SDK drops a CALL whose id it still holds, or answers it GenericError
 * when its payload differs, where the station answered a reused id itself:
 * `admit` refuses such an id, and the session hands that CALL to the
 * station as before. The text of a CALL waits here for the middleware that
 * hands it over (`take`); a CALL the SDK refused before its middleware ran
 * keeps its id held, so a later CALL of that id also goes to the station,
 * until the connection ends (`clear`).
 */
export class AdmittedCalls {
  /** The text of each admitted CALL whose middleware has not run yet. */
  private readonly texts = new Map<string, string>();
  /** The id of each admitted CALL the station is not done with yet. */
  private readonly held = new Set<string>();

  /** Lets the SDK admit `raw`, the CALL `id`: `false` while `id` is held. */
  admit(id: string, raw: string): boolean {
    if (this.held.has(id)) return false;
    this.held.add(id);
    this.texts.set(id, raw);
    return true;
  }

  /**
   * The text of the CALL `id` the middleware hands over, once: undefined for
   * a CALL this did not admit, which `answer` refuses.
   */
  take(id: string): string | undefined {
    const raw = this.texts.get(id);
    this.texts.delete(id);
    return raw;
  }

  /** The station is done with the CALL `id`. */
  done(id: string): void {
    this.held.delete(id);
  }

  /** The connection ended: the SDK holds none of them any longer. */
  clear(): void {
    this.texts.clear();
    this.held.clear();
  }

  /**
   * What the endpoint middleware does with the CALL `id`: hands its text to
   * `handle` and settles once the station is done with it. A CALL the SDK
   * admitted without its text breaks the session's own invariant: `onFault`
   * hears of it and the throw makes the SDK answer it with a CALLERROR, rather
   * than leave a CSMS command unanswered and unseen.
   */
  async answer(
    id: string,
    handle: (raw: string) => Promise<void>,
    onFault: (message: string) => void,
  ): Promise<void> {
    const raw = this.take(id);
    if (raw === undefined) {
      const message = `the ocpp-ts session admitted the CALL "${id}" without its text; the SDK answers it with a CALLERROR`;
      onFault(message);
      throw new Error(message);
    }
    try {
      await handle(raw);
    } finally {
      this.done(id);
    }
  }
}
