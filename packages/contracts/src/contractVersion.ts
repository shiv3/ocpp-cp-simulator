// #111: the version of the daemon's control-plane contract (Socket.IO `rpc`
// methods, `event` envelopes, MCP `call_method`), reported by `server.info`
// and stamped into the exported JSON Schema
// (`packages/contracts/schema/control-plane.schema.json`).
//
// Independent of the app version: a release that changes nothing a client
// can see keeps it. MAJOR.MINOR, following the compatibility rule of #346:
// a new method, a new optional parameter or a new result field is a MINOR
// bump; a removal, a rename past its alias period, a parameter becoming
// required, or a change that refuses input the daemon used to accept (an
// undeclared parameter, say) is a MAJOR bump. A client compares the MAJOR part.
export const CONTROL_PLANE_CONTRACT_VERSION = "2.1";
