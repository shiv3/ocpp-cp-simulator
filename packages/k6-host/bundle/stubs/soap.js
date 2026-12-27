// The OCPP 1.6 SOAP transport is never used in k6: a VU is a 1.6J station
// (`readFleetConfig` refuses every other version).
export class OCPPSoapHandler {
  constructor() {
    throw new Error("OCPP over SOAP is not available in k6");
  }
}
