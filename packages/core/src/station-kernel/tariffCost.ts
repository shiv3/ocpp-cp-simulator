/**
 * What an OCPP 2.x station shows about tariff and cost as state
 * (docs/analyses/station-core.md, slice `tariffCost`, block I): per connector
 * the view of the transaction it shows (running, or the last one that ended),
 * and the tariff text an Authorize answer carried for a token whose
 * transaction has not started. Plain JSON, absent while there is nothing. The
 * running transaction's view is also on the transaction itself, which is what a
 * restart keeps; this slice is not stored.
 *
 * Nothing in this directory may import anything outside it.
 */

export interface TariffMessageValue {
  readonly format: string;
  readonly language?: string;
  readonly content: string;
  readonly source: string;
  readonly at: string;
}

export interface TariffCostViewValue {
  readonly transactionId: string;
  readonly tariff: TariffMessageValue | null;
  readonly runningCost: {
    readonly amount: number;
    readonly source: string;
    readonly at: string;
  } | null;
  readonly finalCost: {
    readonly amount: number;
    readonly at: string;
    readonly stoppedOffline: boolean;
  } | null;
}

export interface TariffCostState {
  /** By connector id. */
  readonly shown?: Readonly<Record<string, TariffCostViewValue>>;
  /** Oldest first. */
  readonly pending?: readonly {
    readonly idToken: string;
    readonly tariff: TariffMessageValue;
  }[];
}

/** The most Authorize tariffs kept for transactions that have not started. */
export const MAX_PENDING_TARIFFS = 100;

/** The slice for a state that holds nothing: absent. */
export function normalizeTariffCost(
  state: TariffCostState,
): TariffCostState | undefined {
  const shown = state.shown && Object.keys(state.shown).length > 0;
  const pending = state.pending && state.pending.length > 0;
  if (!shown && !pending) return undefined;
  return {
    ...(shown ? { shown: state.shown } : {}),
    ...(pending ? { pending: state.pending } : {}),
  };
}

export function shownView(
  state: TariffCostState | undefined,
  connectorId: number,
): TariffCostViewValue | undefined {
  return state?.shown?.[String(connectorId)];
}

export function showView(
  state: TariffCostState | undefined,
  connectorId: number,
  view: TariffCostViewValue | undefined,
): TariffCostState | undefined {
  const shown = { ...state?.shown };
  if (view === undefined) delete shown[String(connectorId)];
  else shown[String(connectorId)] = view;
  return normalizeTariffCost({ ...state, shown });
}

/** The connector that shows `transactionId`, in the order of the views. */
export function connectorShowing(
  state: TariffCostState | undefined,
  transactionId: string,
): number | undefined {
  for (const [id, view] of Object.entries(state?.shown ?? {})) {
    if (view.transactionId === transactionId) return Number(id);
  }
  return undefined;
}

/** `idToken`'s Authorize tariff, replacing an earlier one; `undefined`
 *  withdraws it. The oldest go beyond {@link MAX_PENDING_TARIFFS}. */
export function noteAuthorizeTariff(
  state: TariffCostState | undefined,
  idToken: string,
  tariff: TariffMessageValue | undefined,
): TariffCostState | undefined {
  const kept = (state?.pending ?? []).filter((p) => p.idToken !== idToken);
  const pending =
    tariff === undefined ? kept : [...kept, { idToken, tariff }];
  return normalizeTariffCost({
    ...state,
    pending: pending.slice(Math.max(0, pending.length - MAX_PENDING_TARIFFS)),
  });
}

/** Take (and remove) the Authorize tariff of `idToken`. */
export function takeAuthorizeTariff(
  state: TariffCostState | undefined,
  idToken: string,
): {
  readonly next: TariffCostState | undefined;
  readonly tariff: TariffMessageValue | undefined;
} {
  const tariff = state?.pending?.find((p) => p.idToken === idToken)?.tariff;
  return {
    tariff,
    next:
      tariff === undefined
        ? state
        : noteAuthorizeTariff(state, idToken, undefined),
  };
}
