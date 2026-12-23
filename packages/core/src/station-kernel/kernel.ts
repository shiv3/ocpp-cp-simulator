import type { Command, KernelEvent, SessionView, StopReason } from "./commands";
import {
  connectorViewOf,
  reduceEvse,
  releaseEvse,
  type ConnectorView,
  type EvseInput,
} from "./connectorMachine";
import {
  connectorRefs,
  type Availability,
  type AvailabilityScope,
  type DeferredAction,
  type EvseState,
  type PendingStart,
  type SessionState,
  type StationDocument,
} from "./document";
import {
  deliveredPowerW,
  energyTransferOf,
  openSession,
  startRefusal,
} from "./sessionMachine";

/**
 * The station kernel: `step(document, command)` returns the next document and
 * the events of the turn. A pure function: no clock, no timer, no I/O, no
 * randomness, no OCPP message type. Every guard is evaluated against the
 * document of the turn, so nothing is decided before a wait and applied after
 * it.
 */
export interface StepResult {
  readonly doc: StationDocument;
  readonly events: readonly KernelEvent[];
}

const HEARTBEAT_TIMER = "heartbeat";

const sameView = (a: ConnectorView, b: ConnectorView): boolean =>
  a.operative === b.operative &&
  a.faulted === b.faulted &&
  a.cable === b.cable &&
  a.occupied === b.occupied &&
  a.finishing === b.finishing &&
  a.blockedBySibling === b.blockedBySibling &&
  a.session?.energyTransfer === b.session?.energyTransfer;

/** One turn: the document as it moves and the events in the order they came about. */
class Turn {
  readonly events: KernelEvent[] = [];
  constructor(
    public doc: StationDocument,
    readonly at: number,
  ) {}

  /** Move to `next` and report every connector whose view changed. */
  commit(next: StationDocument): void {
    const previous = this.doc;
    this.doc = next;
    for (const ref of connectorRefs(next)) {
      const before = previous.evses[ref.evseId];
      const after = next.evses[ref.evseId];
      const untouched =
        before === after &&
        previous.availability === next.availability &&
        (after.sessionId === null ||
          previous.sessions[after.sessionId] ===
            next.sessions[after.sessionId]);
      if (untouched) continue;
      const view = connectorViewOf(next, ref.evseId, ref.connectorId);
      if (
        sameView(connectorViewOf(previous, ref.evseId, ref.connectorId), view)
      ) {
        continue;
      }
      this.events.push({
        type: "ConnectorChanged",
        at: this.at,
        forced: false,
        ...ref,
        view,
      });
    }
  }

  reject(command: Command["type"], reason: string): void {
    this.events.push({ type: "CommandRejected", at: this.at, command, reason });
  }
}

const withEvse = (doc: StationDocument, evse: EvseState): StationDocument => ({
  ...doc,
  evses: { ...doc.evses, [evse.id]: evse },
});

const withSession = (
  doc: StationDocument,
  session: SessionState,
): StationDocument => ({
  ...doc,
  sessions: { ...doc.sessions, [session.id]: session },
});

function sessionViewOf(
  doc: StationDocument,
  session: SessionState,
): SessionView {
  const evse = doc.evses[session.evseId];
  const connector =
    session.connectorId === null ? null : evse.connectors[session.connectorId];
  return {
    id: session.id,
    evseId: session.evseId,
    connectorId: session.connectorId,
    token: session.token,
    startedAt: session.startedAt,
    startTrigger: session.startTrigger,
    remoteStartId: session.remoteStartId,
    meterStartWh: session.meterStartWh,
    energyTransfer: session.energyTransfer,
    cable: connector?.cable ?? "unplugged",
  };
}

/** The session of `evse` with its energy path re-derived from the facts. */
function refreshedSession(
  doc: StationDocument,
  evse: EvseState,
  session: SessionState,
): SessionState {
  const connector =
    session.connectorId === null ? null : evse.connectors[session.connectorId];
  const energyTransfer = energyTransferOf(
    {
      cable: connector?.cable ?? "unplugged",
      evReady: evse.ev.ready,
      confirmed: session.confirmed,
      evseSuspended: session.evseSuspended,
    },
    doc.policy,
  );
  return energyTransfer === session.energyTransfer
    ? session
    : { ...session, energyTransfer };
}

/** Store a changed EVSE (and session); say so if the energy path moved. */
function applyEvse(
  turn: Turn,
  evse: EvseState,
  changedSession?: SessionState,
): void {
  let next = withEvse(turn.doc, evse);
  const current =
    changedSession ??
    (evse.sessionId === null ? undefined : next.sessions[evse.sessionId]);
  if (!current) {
    turn.commit(next);
    return;
  }
  const before = turn.doc.sessions[current.id]?.energyTransfer;
  const session = refreshedSession(next, evse, current);
  next = withSession(next, session);
  turn.commit(next);
  if (before !== undefined && before !== session.energyTransfer) {
    turn.events.push({
      type: "SessionEnergyChanged",
      at: turn.at,
      session: sessionViewOf(next, session),
    });
  }
}

function physical(
  turn: Turn,
  command: Command["type"],
  evseId: number,
  input: EvseInput,
): void {
  const evse = turn.doc.evses[evseId];
  if (!evse) return turn.reject(command, "unknown-evse");
  const result = reduceEvse(evse, input);
  if (!result.ok) return turn.reject(command, result.reason);
  applyEvse(turn, result.evse);
}

function beginSession(turn: Turn, evseId: number, start: PendingStart): void {
  const doc = turn.doc;
  const refusal = startRefusal(
    doc.evses[evseId],
    start.connectorId,
    doc.availability === "operative",
  );
  if (refusal !== null) return turn.reject("RequestStart", refusal);
  let evse: EvseState = {
    ...doc.evses[evseId],
    activeConnectorId: start.connectorId,
    finishing: false,
    pendingStart: null,
    sessionId: start.sessionId,
  };
  if (
    doc.policy.sessionImpliesCable &&
    evse.connectors[start.connectorId].cable === "unplugged"
  ) {
    const plugged = reduceEvse(evse, {
      type: "plugIn",
      connectorId: start.connectorId,
    });
    if (plugged.ok) evse = plugged.evse;
  }
  const opened = openSession(evseId, start, turn.at, evse.meter.energyWh);
  const session = refreshedSession(doc, evse, opened);
  // The connector's own report first, then the session: a status that leads
  // into a session is on the wire before the session's first message.
  turn.commit(withSession(withEvse(doc, evse), session));
  turn.events.push({
    type: "SessionStarted",
    at: turn.at,
    session: sessionViewOf(turn.doc, session),
  });
}

function endSession(turn: Turn, evse: EvseState, reason: StopReason): void {
  const session = turn.doc.sessions[evse.sessionId ?? ""];
  if (!session) return turn.reject("StopSession", "no-session");
  turn.events.push({
    type: "SessionEnded",
    at: turn.at,
    session: sessionViewOf(turn.doc, session),
    reason,
    meterStopWh: evse.meter.energyWh,
  });
  const { [session.id]: _ended, ...sessions } = turn.doc.sessions;
  const finishing: EvseState = { ...evse, sessionId: null, finishing: true };
  turn.commit({ ...withEvse(turn.doc, finishing), sessions });
  if (turn.doc.policy.autoVacateAfterSession) {
    turn.commit(withEvse(turn.doc, releaseEvse(finishing)));
  }
  applyScheduledAvailability(turn);
}

/** The session of a scope: any (station), the EVSE's, or the connector's. */
function sessionInScope(
  doc: StationDocument,
  scope: AvailabilityScope,
): boolean {
  if (scope.evseId === null) return Object.keys(doc.sessions).length > 0;
  const evse = doc.evses[scope.evseId];
  if (!evse || evse.sessionId === null) return false;
  return (
    scope.connectorId === null || evse.activeConnectorId === scope.connectorId
  );
}

const scopeExists = (doc: StationDocument, scope: AvailabilityScope): boolean =>
  scope.evseId === null ||
  (doc.evses[scope.evseId] !== undefined &&
    (scope.connectorId === null ||
      doc.evses[scope.evseId].connectors[scope.connectorId] !== undefined));

/** `doc` with `patch` written to the station, EVSE or connector of `scope`. */
function withScope(
  doc: StationDocument,
  scope: AvailabilityScope,
  patch: {
    readonly availability?: Availability;
    readonly scheduledAvailability: Availability | null;
  },
): StationDocument {
  if (scope.evseId === null) return { ...doc, ...patch };
  const evse = doc.evses[scope.evseId];
  if (scope.connectorId === null) return withEvse(doc, { ...evse, ...patch });
  return withEvse(doc, {
    ...evse,
    connectors: {
      ...evse.connectors,
      [scope.connectorId]: { ...evse.connectors[scope.connectorId], ...patch },
    },
  });
}

function setAvailability(
  turn: Turn,
  scope: AvailabilityScope,
  availability: Availability,
): void {
  const before = turn.doc.availability;
  // The station's own report first (OCPP 1.6 connector 0), then connectors.
  const next = withScope(turn.doc, scope, {
    availability,
    scheduledAvailability: null,
  });
  if (next.availability !== before) {
    turn.events.push({
      type: "StationAvailabilityChanged",
      at: turn.at,
      available: next.availability === "operative",
    });
  }
  turn.commit(next);
}

/** After a session ended: make every change that waited for it. */
function applyScheduledAvailability(turn: Turn): void {
  const scopes: AvailabilityScope[] = [{ evseId: null, connectorId: null }];
  for (const ref of connectorRefs(turn.doc)) {
    scopes.push({ evseId: ref.evseId, connectorId: null }, ref);
  }
  for (const scope of scopes) {
    const doc = turn.doc;
    const holder =
      scope.evseId === null
        ? doc
        : scope.connectorId === null
          ? doc.evses[scope.evseId]
          : doc.evses[scope.evseId].connectors[scope.connectorId];
    const scheduled = holder.scheduledAvailability;
    if (scheduled === null || sessionInScope(doc, scope)) continue;
    setAvailability(turn, scope, scheduled);
  }
}

function answer(
  turn: Turn,
  requestId: string,
  outcome: "Accepted" | "Rejected" | "Scheduled",
  deferred?: DeferredAction,
): void {
  if (deferred) {
    turn.doc = {
      ...turn.doc,
      deferred: { ...turn.doc.deferred, [requestId]: deferred },
    };
  }
  turn.events.push({
    type: "RequestAnswered",
    at: turn.at,
    requestId,
    outcome,
  });
}

/** A start is already promised for the EVSE in an answer not yet delivered. */
const startDeferred = (doc: StationDocument, evseId: number): boolean =>
  Object.values(doc.deferred).some(
    (action) => action.type === "beginSession" && action.evseId === evseId,
  );

function runDeferred(turn: Turn, action: DeferredAction): void {
  switch (action.type) {
    case "beginSession":
      beginSession(turn, action.evseId, action.start);
      break;
    case "endSession": {
      // The session may have ended by itself while the answer was on its way.
      const session = turn.doc.sessions[action.sessionId];
      if (!session) return turn.reject("RemoteStopRequested", "no-session");
      endSession(turn, turn.doc.evses[session.evseId], "Remote");
      break;
    }
    case "setAvailability":
      setAvailability(turn, action.scope, action.availability);
      break;
  }
}

function fireTimers(turn: Turn): void {
  const due = Object.entries(turn.doc.timers)
    .filter(([, at]) => at <= turn.at)
    .sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0]));
  for (const [name] of due) {
    if (name !== HEARTBEAT_TIMER) continue;
    turn.events.push({ type: "HeartbeatDue", at: turn.at });
    const intervalMs = turn.doc.registration.heartbeatIntervalS * 1000;
    turn.doc = {
      ...turn.doc,
      timers: { ...turn.doc.timers, [name]: turn.at + intervalMs },
    };
  }
}

export function step(doc: StationDocument, command: Command): StepResult {
  const turn = new Turn({ ...doc, rev: doc.rev + 1 }, command.at);
  switch (command.type) {
    case "Connect":
      turn.doc = {
        ...turn.doc,
        registration: { ...turn.doc.registration, phase: "requested" },
      };
      turn.events.push({
        type: "RegistrationRequested",
        at: command.at,
        identity: turn.doc.identity,
      });
      break;
    case "RegistrationResult": {
      const accepted = command.status === "Accepted";
      const timers = { ...turn.doc.timers };
      if (accepted && command.intervalS > 0) {
        timers[HEARTBEAT_TIMER] = command.at + command.intervalS * 1000;
      }
      turn.doc = {
        ...turn.doc,
        registration: {
          phase: accepted
            ? "accepted"
            : command.status === "Pending"
              ? "pending"
              : "rejected",
          heartbeatIntervalS: command.intervalS,
        },
        timers,
      };
      if (accepted) {
        turn.events.push({
          type: "Registered",
          at: command.at,
          stationAvailable: turn.doc.availability === "operative",
          connectors: connectorRefs(turn.doc).map((ref) => ({
            ...ref,
            view: connectorViewOf(turn.doc, ref.evseId, ref.connectorId),
          })),
        });
      }
      break;
    }
    case "Occupy":
      physical(turn, command.type, command.evseId, {
        type: "occupy",
        connectorId: command.connectorId,
      });
      break;
    case "PlugIn":
      physical(turn, command.type, command.evseId, {
        type: "plugIn",
        connectorId: command.connectorId,
      });
      break;
    case "Vacate":
      physical(turn, command.type, command.evseId, { type: "vacate" });
      break;
    case "Unplug":
      physical(turn, command.type, command.evseId, { type: "unplug" });
      break;
    case "SetEvReady": {
      const evse = turn.doc.evses[command.evseId];
      if (!evse) {
        turn.reject(command.type, "unknown-evse");
        break;
      }
      applyEvse(turn, { ...evse, ev: { ...evse.ev, ready: command.ready } });
      break;
    }
    case "Authorize":
      turn.events.push({
        type: "AuthorizationRequested",
        at: command.at,
        token: command.token,
      });
      break;
    case "RequestStart": {
      const evse = turn.doc.evses[command.evseId];
      const refusal =
        startRefusal(
          evse,
          command.connectorId,
          turn.doc.availability === "operative",
        ) ??
        (evse.pendingStart || startDeferred(turn.doc, command.evseId)
          ? "start-pending"
          : null);
      if (refusal !== null) {
        turn.reject(command.type, refusal);
        break;
      }
      const start: PendingStart = {
        sessionId: command.sessionId,
        connectorId: command.connectorId,
        token: command.token,
        trigger: "Authorized",
        remoteStartId: null,
      };
      if (!turn.doc.policy.authorizeBeforeStart) {
        beginSession(turn, command.evseId, start);
        break;
      }
      turn.doc = withEvse(turn.doc, { ...evse, pendingStart: start });
      turn.events.push({
        type: "AuthorizationRequested",
        at: command.at,
        token: command.token,
      });
      break;
    }
    case "AuthorizationResult":
      for (const evse of Object.values(turn.doc.evses)) {
        const start = evse.pendingStart;
        if (!start || start.token.value !== command.token.value) continue;
        turn.doc = withEvse(turn.doc, { ...evse, pendingStart: null });
        if (command.status !== "Accepted") {
          turn.reject("RequestStart", `token-${command.status}`);
        } else {
          beginSession(turn, evse.id, start);
        }
      }
      break;
    case "SessionConfirmed": {
      const session = turn.doc.sessions[command.sessionId];
      if (!session) {
        turn.reject(command.type, "no-session");
        break;
      }
      const evse = turn.doc.evses[session.evseId];
      if (command.tokenStatus !== "Accepted") {
        endSession(turn, evse, "DeAuthorized");
        break;
      }
      applyEvse(turn, evse, { ...session, confirmed: true });
      break;
    }
    case "StopSession": {
      const evse = turn.doc.evses[command.evseId];
      if (!evse || evse.sessionId === null) {
        turn.reject(command.type, "no-session");
        break;
      }
      endSession(turn, evse, command.reason);
      break;
    }
    case "SetEnergyRegister": {
      const evse = turn.doc.evses[command.evseId];
      if (!evse) {
        turn.reject(command.type, "unknown-evse");
        break;
      }
      turn.doc = withEvse(turn.doc, {
        ...evse,
        meter: { energyWh: command.energyWh },
      });
      break;
    }
    case "SampleMeter": {
      const evse = turn.doc.evses[command.evseId];
      if (!evse) {
        turn.reject(command.type, "unknown-evse");
        break;
      }
      const session =
        evse.sessionId === null ? null : turn.doc.sessions[evse.sessionId];
      turn.events.push({
        type: "MeterSampled",
        at: command.at,
        evseId: evse.id,
        connectorId: evse.activeConnectorId,
        sessionId: evse.sessionId,
        energyWh: evse.meter.energyWh,
        powerW: deliveredPowerW(session, evse),
      });
      break;
    }
    case "ReportStatus":
      if (!turn.doc.evses[command.evseId]?.connectors[command.connectorId]) {
        turn.reject(command.type, "unknown-connector");
        break;
      }
      turn.events.push({
        type: "ConnectorChanged",
        at: command.at,
        forced: true,
        evseId: command.evseId,
        connectorId: command.connectorId,
        view: connectorViewOf(turn.doc, command.evseId, command.connectorId),
      });
      break;
    case "RemoteStartRequested": {
      const evse = turn.doc.evses[command.evseId];
      const connectorId =
        command.connectorId ??
        evse?.activeConnectorId ??
        Number(Object.keys(evse?.connectors ?? {})[0]);
      const refusal =
        startRefusal(
          evse,
          connectorId,
          turn.doc.availability === "operative",
        ) ??
        (evse.pendingStart || startDeferred(turn.doc, command.evseId)
          ? "start-pending"
          : null);
      if (refusal !== null) {
        turn.reject(command.type, refusal);
        answer(turn, command.requestId, "Rejected");
        break;
      }
      // Hold the connector for the session that was just promised.
      if (
        turn.doc.policy.effectsBeforeAnswer &&
        evse.connectors[connectorId].cable === "unplugged"
      ) {
        const claimed = reduceEvse(evse, { type: "occupy", connectorId });
        if (claimed.ok) applyEvse(turn, claimed.evse);
      }
      answer(turn, command.requestId, "Accepted", {
        type: "beginSession",
        evseId: command.evseId,
        start: {
          sessionId: command.sessionId,
          connectorId,
          token: command.token,
          trigger: "RemoteStart",
          remoteStartId: command.remoteStartId,
        },
      });
      break;
    }
    case "RemoteStopRequested": {
      const session =
        command.sessionId === null
          ? undefined
          : turn.doc.sessions[command.sessionId];
      if (!session) {
        turn.reject(command.type, "no-session");
        answer(turn, command.requestId, "Rejected");
        break;
      }
      // The EVSE stops delivering at once; the session ends after the answer.
      if (turn.doc.policy.effectsBeforeAnswer) {
        applyEvse(turn, turn.doc.evses[session.evseId], {
          ...session,
          evseSuspended: true,
        });
      }
      answer(turn, command.requestId, "Accepted", {
        type: "endSession",
        sessionId: session.id,
      });
      break;
    }
    case "SetAvailability": {
      const { scope, availability } = command;
      if (!scopeExists(turn.doc, scope)) {
        turn.reject(command.type, "unknown-scope");
        answer(turn, command.requestId, "Rejected");
        break;
      }
      // Taking a part out of service waits for the session that uses it.
      if (availability === "inoperative" && sessionInScope(turn.doc, scope)) {
        turn.doc = withScope(turn.doc, scope, {
          scheduledAvailability: availability,
        });
        answer(turn, command.requestId, "Scheduled");
        break;
      }
      if (turn.doc.policy.effectsBeforeAnswer) {
        setAvailability(turn, scope, availability);
        answer(turn, command.requestId, "Accepted");
        break;
      }
      answer(turn, command.requestId, "Accepted", {
        type: "setAvailability",
        scope,
        availability,
      });
      break;
    }
    case "AnswerDelivered": {
      const { [command.requestId]: action, ...deferred } = turn.doc.deferred;
      if (!action) break;
      turn.doc = { ...turn.doc, deferred };
      runDeferred(turn, action);
      break;
    }
    case "Tick":
      fireTimers(turn);
      break;
  }
  return { doc: turn.doc, events: turn.events };
}
