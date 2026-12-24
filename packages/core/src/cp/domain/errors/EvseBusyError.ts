/** The EVSE serves another of its connectors. */
export class EvseBusyError extends Error {
  readonly reason = "evseBusy";

  constructor(connectorId: number, takenBy: number) {
    super(
      `evseBusy: connector ${takenBy} of the same EVSE is in use; nothing was done on connector ${connectorId}`,
    );
    this.name = "EvseBusyError";
  }
}
