import { useEffect, useState } from "react";

import { useDataContext } from "@/data/providers/DataProvider";
import { stationClockOf } from "@/data/stationClock";
import type { ChargePointEvent } from "@ocpp-cp-simulator/client/interfaces/ChargePointService";

/** One meter reading: the stations' time it was taken at, the register in Wh
 *  and the power the station reported with it. */
export interface PowerSample {
  t: number;
  wh: number;
  /** Absent from a daemon that does not send the power. */
  kw?: number;
}

export interface ConnectorPower {
  /** Readings of the current transaction, oldest first; empty without one. */
  samples: PowerSample[];
  /** Power now, in kW: the station's own figure with the last reading, else
   *  the slope of the last two; 0 with neither. */
  powerKw: number;
  /** The register when the transaction started (from the daemon, else as far
   *  as the console saw it); null without a transaction. */
  startWh: number | null;
  /** The register integrates the reported power (`meter.energyFromPower`):
   *  no auto meter curve moves it. */
  energyFromPower: boolean;
}

interface Track {
  txId: number | null;
  samples: PowerSample[];
  startWh: number | null;
  energyFromPower: boolean;
}

const MAX_SAMPLES = 720;
const EMPTY: Track = {
  txId: null,
  samples: [],
  startWh: null,
  energyFromPower: false,
};

/*
 * Per connector, outside React: the page remounts a connector's card when the
 * panel switches tabs, and the readings of a running transaction must survive
 * that.
 */
const tracks = new Map<string, Track>();

/** Forget every connector's readings (tests). */
export function clearConnectorPowerCache(): void {
  tracks.clear();
}

/** The power at each reading: the station's own, else the slope from the
 *  reading before (none for the first). */
export function powerPoints(
  samples: readonly PowerSample[],
): Array<{ t: number; kw: number }> {
  return samples.flatMap((sample, i) => {
    if (sample.kw !== undefined) return [{ t: sample.t, kw: sample.kw }];
    if (i === 0) return [];
    const before = samples[i - 1];
    const ms = sample.t - before.t;
    // Wh per ms × 3600 is kW; a register set back by hand reads as 0, not < 0.
    const kw = ms > 0 ? Math.max(0, ((sample.wh - before.wh) / ms) * 3600) : 0;
    return [{ t: sample.t, kw }];
  });
}

/** At the limit every other older reading goes, so that the line still
 *  starts where the session did, however often the register moves. */
function withSample(samples: PowerSample[], next: PowerSample): PowerSample[] {
  const kept =
    samples.length < MAX_SAMPLES
      ? samples
      : samples.filter((_, i) => i % 2 === 0);
  return [...kept, next];
}

function toPower(track: Track): ConnectorPower {
  return {
    samples: track.samples,
    powerKw: powerPoints(track.samples.slice(-2)).at(-1)?.kw ?? 0,
    startWh: track.startWh,
    energyFromPower: track.energyFromPower,
  };
}

/**
 * The meter readings of a connector's current transaction, from its
 * `connector-meter` events (and the snapshot), with the station's power at
 * each. The times are the stations' (`stationClockOf`): on a simulated clock
 * the wall time between two events says nothing about the session. A new
 * transaction id starts the samples over.
 */
export function useConnectorPower(
  cpId: string,
  connectorId: number,
): ConnectorPower {
  const { chargePointService } = useDataContext();
  const key = `${cpId}\u0000${connectorId}`;
  const [track, setTrack] = useState<Track>(() => tracks.get(key) ?? EMPTY);

  useEffect(() => {
    let cancelled = false;
    const clock = stationClockOf(chargePointService);
    let current = tracks.get(key) ?? EMPTY;
    let lastWh: number | null =
      current.samples[current.samples.length - 1]?.wh ?? null;
    let lastKw: number | undefined;
    setTrack(current);

    const commit = (next: Track) => {
      current = next;
      tracks.set(key, next);
      if (!cancelled) setTrack(next);
    };
    /** The stations' time of an event, which moves a stepped clock along. */
    const timeOf = (at: Date | undefined): number => {
      if (!at) return clock.now();
      clock.reached(at.getTime());
      return at.getTime();
    };
    const sampleOf = (t: number, wh: number): PowerSample => ({
      t,
      wh,
      ...(lastKw === undefined ? {} : { kw: lastKw }),
    });
    const record = (t: number, wh: number, powerW: number | undefined) => {
      lastWh = wh;
      lastKw = powerW === undefined ? undefined : powerW / 1000;
      if (current.txId == null) return;
      commit({
        ...current,
        samples: withSample(current.samples, sampleOf(t, wh)),
      });
    };
    const onTransaction = (
      txId: number | null,
      t: number,
      meterStartWh: number | null = null,
    ) => {
      if (txId === current.txId) return;
      // StartTransaction's meterStart is the register at that moment.
      commit({
        ...current,
        txId,
        samples: txId == null || lastWh == null ? [] : [sampleOf(t, lastWh)],
        startWh: txId == null ? null : (meterStartWh ?? lastWh),
      });
    };

    void Promise.all([chargePointService.getChargePoint(cpId), clock.ready()])
      .then(([snapshot]) => {
        const connector = snapshot?.connectors.find(
          (c) => c.id === connectorId,
        );
        if (cancelled) return;
        flush();
        if (!connector) return;
        const { metering } = connector;
        const energyFromPower = metering?.energyFromPower ?? false;
        if (energyFromPower !== current.energyFromPower) {
          commit({ ...current, energyFromPower });
        }
        if (connector.transactionId !== current.txId) {
          lastWh = connector.meterValue;
          lastKw = metering && metering.powerW / 1000;
          onTransaction(
            connector.transactionId,
            clock.now(),
            metering?.meterStartWh,
          );
        } else if (lastWh !== connector.meterValue) {
          record(clock.now(), connector.meterValue, metering?.powerW);
        }
        // The replay of the subscription may have named the transaction
        // first, with the register as it reads now.
        if (metering && connector.transactionId === current.txId) {
          commit({ ...current, startWh: metering.meterStartWh });
        }
      })
      .catch(() => {
        // The card's own view reports a failed snapshot; nothing to add here.
      });

    const apply = (event: ChargePointEvent) => {
      if (!("connectorId" in event) || event.connectorId !== connectorId) {
        return;
      }
      if (event.type === "connector-meter") {
        record(timeOf(event.at), event.meterValue, event.powerW);
      } else if (event.type === "connector-transaction") {
        onTransaction(event.transactionId, timeOf(event.at));
      } else if (
        event.type === "connector-status" &&
        event.powerW !== undefined
      ) {
        // A pause or a resume changes the power with no reading of its own.
        if (lastWh == null) lastKw = event.powerW / 1000;
        else record(timeOf(event.at), lastWh, event.powerW);
      }
    };

    // An event without a time of its own waits until the clock is known.
    const early: ChargePointEvent[] = [];
    const flush = () => early.splice(0).forEach(apply);
    void clock.ready().then(flush);
    const unsubscribe = chargePointService.subscribe(cpId, (event) => {
      if (clock.known) apply(event);
      else early.push(event);
    });

    return () => {
      cancelled = true;
      unsubscribe?.();
    };
  }, [chargePointService, cpId, connectorId, key]);

  return toPower(track);
}
