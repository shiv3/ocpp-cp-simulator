// The OCPP 2.0.1 / 2.1 side of the station (the message handler, the 2.1
// inbound registry, the payload checks of both). A k6 VU is an OCPP 1.6J
// station (`readFleetConfig` refuses every other version), so
// `getProtocolProfile` never selects them. A call that would reach one fails
// loudly instead.
const unavailable = (what) => {
  throw new Error(`${what} is not available in the k6 engine (OCPP 1.6J only)`);
};
export class OCPPMessageHandlerV201 {
  constructor() {
    unavailable("The OCPP 2.x message handler");
  }
}
export const buildV21InboundRegistry = () =>
  unavailable("The OCPP 2.1 inbound registry");
export const outgoingV201Warning = () =>
  unavailable("OCPP 2.0.1 payload validation");
export const outgoingV21Warning = () =>
  unavailable("OCPP 2.1 payload validation");
