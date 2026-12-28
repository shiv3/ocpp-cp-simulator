import { describe, expect, it } from "vitest";

import {
  buildSoapEnvelope,
  OCPP15_SOAP_NAMESPACES,
  parseSoapFaultEnvelope,
  parseSoapEnvelope,
  soapContentTypeForOperation,
  WSA_ANONYMOUS_ADDRESS,
} from "../soapEnvelope";
import {
  OCPP12_DIALECT,
  OCPP12_SOAP_NAMESPACES,
  OCPP16_DIALECT,
  OCPP16_SOAP_NAMESPACES,
} from "../dialect";

const CHARGE_BOX_IDENTITY = "CP-001";
const CALLBACK_URL =
  "http://127.0.0.1:9700/ocpp/soap/CP-001/ChargePointService";
const CENTRAL_SYSTEM_URL =
  "http://127.0.0.1:8180/steve/services/CentralSystemService";

describe("OCPP 1.5 SOAP envelope builder", () => {
  it("builds the exact BootNotification request envelope", () => {
    const xml = buildSoapEnvelope({
      operation: "BootNotification",
      chargeBoxIdentity: CHARGE_BOX_IDENTITY,
      messageId: "uuid:boot-1",
      from: CALLBACK_URL,
      to: CENTRAL_SYSTEM_URL,
      payload: {
        meterSerialNumber: "Meter-Serial",
        meterType: "AC",
        imsi: "IMSI",
        iccid: "ICCID",
        firmwareVersion: "1.2.3",
        chargeBoxSerialNumber: "Box-Serial",
        chargePointSerialNumber: "Point-Serial",
        chargePointModel: "Model-A",
        chargePointVendor: "Vendor-A",
      },
    });

    expect(xml).toBe(
      '<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope" xmlns:a="http://www.w3.org/2005/08/addressing" xmlns:o="urn://Ocpp/Cs/2012/06/"><s:Header><o:chargeBoxIdentity>CP-001</o:chargeBoxIdentity><a:Action s:mustUnderstand="true">/BootNotification</a:Action><a:MessageID s:mustUnderstand="true">uuid:boot-1</a:MessageID><a:From><a:Address>http://127.0.0.1:9700/ocpp/soap/CP-001/ChargePointService</a:Address></a:From><a:ReplyTo><a:Address>http://www.w3.org/2005/08/addressing/anonymous</a:Address></a:ReplyTo><a:To s:mustUnderstand="true">http://127.0.0.1:8180/steve/services/CentralSystemService</a:To></s:Header><s:Body><o:bootNotificationRequest><o:chargePointVendor>Vendor-A</o:chargePointVendor><o:chargePointModel>Model-A</o:chargePointModel><o:chargePointSerialNumber>Point-Serial</o:chargePointSerialNumber><o:chargeBoxSerialNumber>Box-Serial</o:chargeBoxSerialNumber><o:firmwareVersion>1.2.3</o:firmwareVersion><o:iccid>ICCID</o:iccid><o:imsi>IMSI</o:imsi><o:meterType>AC</o:meterType><o:meterSerialNumber>Meter-Serial</o:meterSerialNumber></o:bootNotificationRequest></s:Body></s:Envelope>',
    );
    expect(soapContentTypeForOperation("BootNotification")).toBe(
      'application/soap+xml; charset=utf-8; action="/BootNotification"',
    );
  });

  it("omits iccid and imsi from the BootNotification when the payload has none (#929)", () => {
    const xml = buildSoapEnvelope({
      operation: "BootNotification",
      chargeBoxIdentity: CHARGE_BOX_IDENTITY,
      messageId: "uuid:boot-2",
      from: CALLBACK_URL,
      to: CENTRAL_SYSTEM_URL,
      payload: {
        chargePointModel: "Model-A",
        chargePointVendor: "Vendor-A",
      },
    });
    expect(xml).not.toContain("iccid");
    expect(xml).not.toContain("imsi");
    expect(xml).toContain("<o:chargePointModel>Model-A</o:chargePointModel>");
  });

  it("builds the exact Heartbeat request envelope", () => {
    const xml = buildSoapEnvelope({
      operation: "Heartbeat",
      chargeBoxIdentity: CHARGE_BOX_IDENTITY,
      messageId: "uuid:heartbeat-1",
      from: CALLBACK_URL,
      to: CENTRAL_SYSTEM_URL,
    });

    expect(xml).toBe(
      '<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope" xmlns:a="http://www.w3.org/2005/08/addressing" xmlns:o="urn://Ocpp/Cs/2012/06/"><s:Header><o:chargeBoxIdentity>CP-001</o:chargeBoxIdentity><a:Action s:mustUnderstand="true">/Heartbeat</a:Action><a:MessageID s:mustUnderstand="true">uuid:heartbeat-1</a:MessageID><a:From><a:Address>http://127.0.0.1:9700/ocpp/soap/CP-001/ChargePointService</a:Address></a:From><a:ReplyTo><a:Address>http://www.w3.org/2005/08/addressing/anonymous</a:Address></a:ReplyTo><a:To s:mustUnderstand="true">http://127.0.0.1:8180/steve/services/CentralSystemService</a:To></s:Header><s:Body><o:heartbeatRequest></o:heartbeatRequest></s:Body></s:Envelope>',
    );
  });
});

describe("OCPP 1.5 SOAP envelope parser", () => {
  it("parses a BootNotification response with heartbeatInterval", () => {
    const parsed = parseSoapEnvelope(
      `<s:Envelope xmlns:s="${OCPP15_SOAP_NAMESPACES.SOAP12}" xmlns:a="${OCPP15_SOAP_NAMESPACES.WSA}" xmlns:cs="${OCPP15_SOAP_NAMESPACES.CS}"><s:Header><cs:chargeBoxIdentity>CP-001</cs:chargeBoxIdentity><a:Action s:mustUnderstand="true">/BootNotificationResponse</a:Action><a:MessageID s:mustUnderstand="true">uuid:boot-conf-1</a:MessageID><a:From s:mustUnderstand="true"><a:Address>${CENTRAL_SYSTEM_URL}</a:Address></a:From><a:ReplyTo s:mustUnderstand="true"><a:Address>${WSA_ANONYMOUS_ADDRESS}</a:Address></a:ReplyTo><a:To s:mustUnderstand="true">${CALLBACK_URL}</a:To><a:RelatesTo s:mustUnderstand="true">uuid:boot-1</a:RelatesTo></s:Header><s:Body><cs:bootNotificationResponse><cs:status>Accepted</cs:status><cs:currentTime>2026-06-30T00:00:00Z</cs:currentTime><cs:heartbeatInterval>300</cs:heartbeatInterval></cs:bootNotificationResponse></s:Body></s:Envelope>`,
    );

    expect(parsed).toMatchObject({
      operation: "BootNotification",
      kind: "response",
      action: "/BootNotificationResponse",
      messageId: "uuid:boot-conf-1",
      relatesTo: "uuid:boot-1",
      namespace: OCPP15_SOAP_NAMESPACES.CS,
      wrapper: "bootNotificationResponse",
      payload: {
        status: "Accepted",
        currentTime: "2026-06-30T00:00:00Z",
        heartbeatInterval: 300,
      },
    });
    expect(parsed.payload).not.toHaveProperty("interval");
  });

  it("accepts the 1.2 response action SteVe writes", () => {
    // The OCPP 1.2 WSDLs declare no wsaw:Action on their outputs. SteVe
    // writes "<namespace>/<portType>/<operation>Response", where the WSDL
    // binding's default is the ":" form; both read, each for its own
    // operation only.
    const parsed = parseSoapEnvelope(
      `<s:Envelope xmlns:s="${OCPP12_SOAP_NAMESPACES.SOAP12}" xmlns:a="${OCPP12_SOAP_NAMESPACES.WSA}" xmlns:cs="${OCPP12_SOAP_NAMESPACES.CS}"><s:Header><cs:chargeBoxIdentity>CP-001</cs:chargeBoxIdentity><a:Action s:mustUnderstand="true">urn://Ocpp/Cs/2010/08/CentralSystemService/BootNotificationResponse</a:Action><a:MessageID s:mustUnderstand="true">urn:uuid:boot-conf-2</a:MessageID><a:To s:mustUnderstand="true">${WSA_ANONYMOUS_ADDRESS}</a:To><a:RelatesTo s:mustUnderstand="true">uuid:boot-2</a:RelatesTo></s:Header><s:Body><cs:bootNotificationResponse><cs:status>Accepted</cs:status><cs:currentTime>2026-06-30T00:00:00Z</cs:currentTime><cs:heartbeatInterval>300</cs:heartbeatInterval></cs:bootNotificationResponse></s:Body></s:Envelope>`,
      OCPP12_DIALECT,
    );

    expect(parsed).toMatchObject({
      operation: "BootNotification",
      kind: "response",
      action:
        "urn://Ocpp/Cs/2010/08/CentralSystemService/BootNotificationResponse",
      relatesTo: "uuid:boot-2",
      payload: { status: "Accepted", heartbeatInterval: 300 },
    });
  });

  it("still rejects a wsa:Action whose trailing operation segment is wrong", () => {
    expect(() =>
      parseSoapEnvelope(
        `<s:Envelope xmlns:s="${OCPP15_SOAP_NAMESPACES.SOAP12}" xmlns:a="${OCPP15_SOAP_NAMESPACES.WSA}" xmlns:cs="${OCPP15_SOAP_NAMESPACES.CS}"><s:Header><cs:chargeBoxIdentity>CP-001</cs:chargeBoxIdentity><a:Action s:mustUnderstand="true">urn://Ocpp/Cs/2012/06/CentralSystemService/HeartbeatResponse</a:Action><a:MessageID s:mustUnderstand="true">urn:uuid:mismatch-1</a:MessageID><a:To s:mustUnderstand="true">${WSA_ANONYMOUS_ADDRESS}</a:To><a:RelatesTo s:mustUnderstand="true">uuid:boot-3</a:RelatesTo></s:Header><s:Body><cs:bootNotificationResponse><cs:status>Accepted</cs:status></cs:bootNotificationResponse></s:Body></s:Envelope>`,
      ),
    ).toThrow(/action-mismatch at Action/);
  });

  it("parses a CSMS-to-CP RemoteStartTransaction request", () => {
    const parsed = parseSoapEnvelope(
      `<s:Envelope xmlns:s="${OCPP15_SOAP_NAMESPACES.SOAP12}" xmlns:a="${OCPP15_SOAP_NAMESPACES.WSA}" xmlns:cp="${OCPP15_SOAP_NAMESPACES.CP}"><s:Header><cp:chargeBoxIdentity>CP-001</cp:chargeBoxIdentity><a:Action s:mustUnderstand="true">/RemoteStartTransaction</a:Action><a:MessageID s:mustUnderstand="true">uuid:remote-start-1</a:MessageID><a:From s:mustUnderstand="true"><a:Address>${CENTRAL_SYSTEM_URL}</a:Address></a:From><a:ReplyTo s:mustUnderstand="true"><a:Address>${WSA_ANONYMOUS_ADDRESS}</a:Address></a:ReplyTo><a:To s:mustUnderstand="true">${CALLBACK_URL}</a:To></s:Header><s:Body><cp:remoteStartTransactionRequest><cp:idTag>TAG-DEMO</cp:idTag><cp:connectorId>1</cp:connectorId></cp:remoteStartTransactionRequest></s:Body></s:Envelope>`,
    );

    expect(parsed).toMatchObject({
      operation: "RemoteStartTransaction",
      kind: "request",
      action: "/RemoteStartTransaction",
      chargeBoxIdentity: CHARGE_BOX_IDENTITY,
      namespace: OCPP15_SOAP_NAMESPACES.CP,
      wrapper: "remoteStartTransactionRequest",
      payload: {
        idTag: "TAG-DEMO",
        connectorId: 1,
      },
    });
  });

  it("decodes predefined entities and character references, and the reply escapes once", () => {
    const parsed = parseSoapEnvelope(
      `<s:Envelope xmlns:s="${OCPP15_SOAP_NAMESPACES.SOAP12}" xmlns:a="${OCPP15_SOAP_NAMESPACES.WSA.replace(/\//g, "&#x2F;")}" xmlns:cp="${OCPP15_SOAP_NAMESPACES.CP}"><s:Header><cp:chargeBoxIdentity>CP-001</cp:chargeBoxIdentity><a:Action s:mustUnderstand="true">/RemoteStartTransaction</a:Action><a:MessageID s:mustUnderstand="true">uuid:remote-start-&amp;-1</a:MessageID><a:From s:mustUnderstand="true"><a:Address>${CENTRAL_SYSTEM_URL}</a:Address></a:From><a:ReplyTo s:mustUnderstand="true"><a:Address>${WSA_ANONYMOUS_ADDRESS}</a:Address></a:ReplyTo><a:To s:mustUnderstand="true">${CALLBACK_URL}</a:To></s:Header><s:Body><cp:remoteStartTransactionRequest><cp:idTag>A&amp;B &lt;x&gt; &#65;</cp:idTag><cp:connectorId>1</cp:connectorId></cp:remoteStartTransactionRequest></s:Body></s:Envelope>`,
    );

    expect(parsed.messageId).toBe("uuid:remote-start-&-1");
    expect(parsed.payload).toMatchObject({
      idTag: "A&B <x> A",
    });

    const reply = buildSoapEnvelope({
      operation: "Authorize",
      chargeBoxIdentity: CHARGE_BOX_IDENTITY,
      messageId: parsed.messageId,
      from: CALLBACK_URL,
      to: CENTRAL_SYSTEM_URL,
      payload: { idTag: (parsed.payload as { idTag: string }).idTag },
    });
    expect(reply).toContain("<o:idTag>A&amp;B &lt;x&gt; A</o:idTag>");
    expect(reply).toContain("uuid:remote-start-&amp;-1");
    expect(reply).not.toContain("&amp;amp;");
  });

  it("refuses an undeclared named entity", () => {
    expect(() =>
      parseSoapEnvelope(
        `<s:Envelope xmlns:s="${OCPP15_SOAP_NAMESPACES.SOAP12}" xmlns:a="${OCPP15_SOAP_NAMESPACES.WSA}" xmlns:cp="${OCPP15_SOAP_NAMESPACES.CP}"><s:Header><cp:chargeBoxIdentity>CP-001</cp:chargeBoxIdentity><a:Action s:mustUnderstand="true">/RemoteStartTransaction</a:Action><a:MessageID s:mustUnderstand="true">uuid:remote-start-2</a:MessageID><a:To s:mustUnderstand="true">${CALLBACK_URL}</a:To></s:Header><s:Body><cp:remoteStartTransactionRequest><cp:idTag>&nbsp;&amp;amp;</cp:idTag></cp:remoteStartTransactionRequest></s:Body></s:Envelope>`,
      ),
    ).toThrow(/SOAP envelope refused: entity/);
  });

  it("rejects DOCTYPE and entity-bearing XML before parsing", () => {
    expect(() =>
      parseSoapEnvelope(
        `<!DOCTYPE s:Envelope [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><s:Envelope xmlns:s="${OCPP15_SOAP_NAMESPACES.SOAP12}" xmlns:a="${OCPP15_SOAP_NAMESPACES.WSA}" xmlns:cs="${OCPP15_SOAP_NAMESPACES.CS}"><s:Header><cs:chargeBoxIdentity>&xxe;</cs:chargeBoxIdentity></s:Header><s:Body><cs:heartbeatRequest/></s:Body></s:Envelope>`,
      ),
    ).toThrow(/SOAP envelope refused: doctype/);
  });

  it("parses a SOAP 1.2 Fault, its detail left out", () => {
    const parsed = parseSoapFaultEnvelope(
      `<s:Envelope xmlns:s="${OCPP15_SOAP_NAMESPACES.SOAP12}"><s:Body><s:Fault><s:Code><s:Value>s:Sender</s:Value></s:Code><s:Reason><s:Text xml:lang="en">Rejected by CSMS</s:Text></s:Reason><s:Detail><m:error xmlns:m="urn:test"><m:code>E42</m:code></m:error></s:Detail></s:Fault></s:Body></s:Envelope>`,
    );

    expect(parsed).toEqual({
      code: "s:Sender",
      reason: "Rejected by CSMS",
    });
  });
});

describe("OCPP 1.2 SOAP envelope builder", () => {
  it("builds a BootNotification request with 1.2 namespace", () => {
    const xml = buildSoapEnvelope({
      operation: "BootNotification",
      chargeBoxIdentity: CHARGE_BOX_IDENTITY,
      messageId: "uuid:boot-12-1",
      from: CALLBACK_URL,
      to: CENTRAL_SYSTEM_URL,
      payload: {
        chargePointVendor: "Vendor-A",
        chargePointModel: "Model-A",
        chargePointSerialNumber: "Point-Serial",
        chargeBoxSerialNumber: "Box-Serial",
        firmwareVersion: "1.2.3",
      },
      dialect: OCPP12_DIALECT,
    });

    // Assert 1.2 CS namespace in output
    expect(xml).toContain(`xmlns:o="${OCPP12_SOAP_NAMESPACES.CS}"`);
    expect(xml).not.toContain(OCPP15_SOAP_NAMESPACES.CS);
    expect(xml).toContain("<o:bootNotificationRequest>");
  });

  it("throws when trying to build DataTransfer with 1.2 dialect", () => {
    expect(() =>
      buildSoapEnvelope({
        operation: "DataTransfer",
        chargeBoxIdentity: CHARGE_BOX_IDENTITY,
        messageId: "uuid:dt-1",
        from: CALLBACK_URL,
        to: CENTRAL_SYSTEM_URL,
        payload: { vendorId: "test" },
        dialect: OCPP12_DIALECT,
      }),
    ).toThrow(
      /not available.*DataTransfer|operation.*not.*available|OCPP-1.2/i,
    );
  });
});

describe("OCPP 1.2 SOAP envelope parser", () => {
  it("parses a 1.2 Reset request with 1.2 CP namespace", () => {
    const parsed = parseSoapEnvelope(
      `<s:Envelope xmlns:s="${OCPP12_SOAP_NAMESPACES.SOAP12}" xmlns:a="${OCPP12_SOAP_NAMESPACES.WSA}" xmlns:cp="${OCPP12_SOAP_NAMESPACES.CP}"><s:Header><cp:chargeBoxIdentity>CP-001</cp:chargeBoxIdentity><a:Action s:mustUnderstand="true">/Reset</a:Action><a:MessageID s:mustUnderstand="true">uuid:reset-1</a:MessageID><a:From s:mustUnderstand="true"><a:Address>${CENTRAL_SYSTEM_URL}</a:Address></a:From><a:ReplyTo s:mustUnderstand="true"><a:Address>${WSA_ANONYMOUS_ADDRESS}</a:Address></a:ReplyTo><a:To s:mustUnderstand="true">${CALLBACK_URL}</a:To></s:Header><s:Body><cp:resetRequest><cp:type>Hard</cp:type></cp:resetRequest></s:Body></s:Envelope>`,
      OCPP12_DIALECT,
    );

    expect(parsed).toMatchObject({
      operation: "Reset",
      kind: "request",
      action: "/Reset",
      chargeBoxIdentity: CHARGE_BOX_IDENTITY,
      namespace: OCPP12_SOAP_NAMESPACES.CP,
      wrapper: "resetRequest",
      payload: {
        type: "Hard",
      },
    });
  });

  it("throws when parsing DataTransfer with 1.2 dialect", () => {
    expect(() => {
      parseSoapEnvelope(
        `<s:Envelope xmlns:s="${OCPP12_SOAP_NAMESPACES.SOAP12}" xmlns:a="${OCPP12_SOAP_NAMESPACES.WSA}" xmlns:cs="${OCPP12_SOAP_NAMESPACES.CS}"><s:Header><cs:chargeBoxIdentity>CP-001</cs:chargeBoxIdentity><a:Action s:mustUnderstand="true">/DataTransfer</a:Action><a:MessageID s:mustUnderstand="true">uuid:dt-1</a:MessageID><a:From s:mustUnderstand="true"><a:Address>${CENTRAL_SYSTEM_URL}</a:Address></a:From><a:ReplyTo s:mustUnderstand="true"><a:Address>${WSA_ANONYMOUS_ADDRESS}</a:Address></a:ReplyTo><a:To s:mustUnderstand="true">${CALLBACK_URL}</a:To></s:Header><s:Body><cs:dataTransferRequest><cs:vendorId>test</cs:vendorId></cs:dataTransferRequest></s:Body></s:Envelope>`,
        OCPP12_DIALECT,
      );
    }).toThrow(/SOAP envelope refused: unknown-operation/);
  });
});

describe("OCPP 1.6 SOAP envelope builder", () => {
  it("builds BootNotification request with 1.6 CS namespace", () => {
    const xml = buildSoapEnvelope({
      operation: "BootNotification",
      chargeBoxIdentity: CHARGE_BOX_IDENTITY,
      messageId: "uuid:boot-16-1",
      from: CALLBACK_URL,
      to: CENTRAL_SYSTEM_URL,
      payload: {
        chargePointVendor: "Vendor-B",
        chargePointModel: "Model-B",
        chargePointSerialNumber: "Serial-B",
        chargeBoxSerialNumber: "Box-B",
        firmwareVersion: "2.0",
      },
      dialect: OCPP16_DIALECT,
    });

    // Assert 1.6 CS namespace (2015/10 year) in output
    expect(xml).toContain(`xmlns:o="${OCPP16_SOAP_NAMESPACES.CS}"`);
    expect(xml).toContain("urn://Ocpp/Cs/2015/10/");
    expect(xml).not.toContain(OCPP15_SOAP_NAMESPACES.CS);
    expect(xml).toContain("<o:bootNotificationRequest>");
  });

  it("builds StatusNotification request with 1.6 enums (Preparing passthrough)", () => {
    const xml = buildSoapEnvelope({
      operation: "StatusNotification",
      chargeBoxIdentity: CHARGE_BOX_IDENTITY,
      messageId: "uuid:status-16-1",
      from: CALLBACK_URL,
      to: CENTRAL_SYSTEM_URL,
      payload: {
        connectorId: 1,
        status: "Preparing",
        errorCode: "EVCommunicationError",
      },
      dialect: OCPP16_DIALECT,
    });

    // Assert 1.6 enums are passed through unchanged (not collapsed to 1.5 equivalents)
    expect(xml).toContain("<o:status>Preparing</o:status>");
    expect(xml).toContain("<o:errorCode>EVCommunicationError</o:errorCode>");
  });

  it("builds MeterValues request with child elements (not attributes)", () => {
    const xml = buildSoapEnvelope({
      operation: "MeterValues",
      chargeBoxIdentity: CHARGE_BOX_IDENTITY,
      messageId: "uuid:meter-16-1",
      from: CALLBACK_URL,
      to: CENTRAL_SYSTEM_URL,
      payload: {
        connectorId: 1,
        transactionId: 42,
        meterValue: [
          {
            timestamp: "2026-06-30T12:00:00Z",
            sampledValue: [
              {
                value: "1234",
                measurand: "Energy.Active.Import.Register",
                unit: "Wh",
              },
            ],
          },
        ],
      },
      dialect: OCPP16_DIALECT,
    });

    // Assert child elements structure (not @_ attributes)
    expect(xml).toContain("<o:meterValue>");
    expect(xml).toContain("<o:sampledValue>");
    expect(xml).toContain("<o:value>1234</o:value>");
    expect(xml).toContain("<o:measurand>Energy.Active.Import.Register");
    expect(xml).toContain("<o:unit>Wh</o:unit>");
    // Should NOT contain attributes
    expect(xml).not.toContain("@_measurand");
    expect(xml).not.toContain("@_unit");
  });
});

/** A Fault as SteVe 3.15.0 (Apache CXF) writes it for an OCPP-S 1.6
 *  operation: CXF's default fault action of that operation, and a subcode. */
function steveCxfFault(action: string): string {
  return (
    `<soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope"><soap:Header>` +
    `<Action xmlns="http://www.w3.org/2005/08/addressing">${action}</Action>` +
    `<MessageID xmlns="http://www.w3.org/2005/08/addressing">urn:uuid:3f0b6c1e-1d1a-4d55-9f2b-6a3e0c8d7f10</MessageID>` +
    `<To xmlns="http://www.w3.org/2005/08/addressing">http://www.w3.org/2005/08/addressing/anonymous</To>` +
    `<RelatesTo xmlns="http://www.w3.org/2005/08/addressing">uuid:boot-1</RelatesTo></soap:Header>` +
    `<soap:Body><soap:Fault><soap:Code><soap:Value>soap:Sender</soap:Value><soap:Subcode>` +
    `<soap:Value xmlns:ns1="urn://Ocpp/Cs/2015/10/">ns1:SecurityError</soap:Value></soap:Subcode></soap:Code>` +
    `<soap:Reason><soap:Text xml:lang="en">Sender failed authentication or is not authorized to use the requested operation.</soap:Text></soap:Reason>` +
    `</soap:Fault></soap:Body></soap:Envelope>`
  );
}

describe("SOAP Faults of an Apache CXF CSMS (open-ocpp-stack/ocpp-ts#341)", () => {
  const BOOT_FAULT =
    "urn://Ocpp/Cs/2015/10/:CentralSystemService:BootNotification:Fault:SoapFault";

  it("reads SteVe's Fault of the operation called", () => {
    expect(
      parseSoapFaultEnvelope(
        steveCxfFault(BOOT_FAULT),
        OCPP16_DIALECT,
        "BootNotification",
      ),
    ).toEqual({
      code: "s:Sender",
      reason:
        "Sender failed authentication or is not authorized to use the requested operation.",
    });
  });

  it.each([
    ["no operation is named", undefined],
    ["another operation was called", "Heartbeat" as const],
  ])("accepts no CXF action when %s", (_, operation) => {
    expect(
      parseSoapFaultEnvelope(
        steveCxfFault(BOOT_FAULT),
        OCPP16_DIALECT,
        operation,
      ),
    ).toBeNull();
  });

  it("accepts no other action, even for the operation called", () => {
    expect(
      parseSoapFaultEnvelope(
        steveCxfFault("urn://Ocpp/Cs/2015/10/:Anything"),
        OCPP16_DIALECT,
        "BootNotification",
      ),
    ).toBeNull();
  });
});

describe("SOAP refusals name the role that knows the operation", () => {
  it("reports a malformed request to the CSMS's service as its body", () => {
    // A BootNotification without its required chargePointVendor: the station
    // does not know the operation, the CSMS does and refuses its body.
    const xml = `<s:Envelope xmlns:s="${OCPP16_SOAP_NAMESPACES.SOAP12}" xmlns:a="${OCPP16_SOAP_NAMESPACES.WSA}" xmlns:cs="${OCPP16_SOAP_NAMESPACES.CS}"><s:Header><cs:chargeBoxIdentity>CP-001</cs:chargeBoxIdentity><a:Action s:mustUnderstand="true">/BootNotification</a:Action><a:MessageID s:mustUnderstand="true">uuid:boot-1</a:MessageID><a:From><a:Address>${CALLBACK_URL}</a:Address></a:From><a:To s:mustUnderstand="true">${CENTRAL_SYSTEM_URL}</a:To></s:Header><s:Body><cs:bootNotificationRequest><cs:chargePointModel>M</cs:chargePointModel></cs:bootNotificationRequest></s:Body></s:Envelope>`;
    expect(() => parseSoapEnvelope(xml, OCPP16_DIALECT)).toThrow(
      /SOAP envelope refused: invalid-body/,
    );
  });

  it("still reports an operation neither service has as unknown", () => {
    const xml = `<s:Envelope xmlns:s="${OCPP16_SOAP_NAMESPACES.SOAP12}" xmlns:a="${OCPP16_SOAP_NAMESPACES.WSA}" xmlns:cs="${OCPP16_SOAP_NAMESPACES.CS}"><s:Header><cs:chargeBoxIdentity>CP-001</cs:chargeBoxIdentity><a:Action s:mustUnderstand="true">/Nonexistent</a:Action><a:MessageID s:mustUnderstand="true">uuid:x-1</a:MessageID><a:To s:mustUnderstand="true">${CENTRAL_SYSTEM_URL}</a:To></s:Header><s:Body><cs:nonexistentRequest/></s:Body></s:Envelope>`;
    expect(() => parseSoapEnvelope(xml, OCPP16_DIALECT)).toThrow(
      /SOAP envelope refused: unknown-operation/,
    );
  });
});

describe("legacy members the WSDL does not declare", () => {
  const meterValues = (sample: Record<string, string>) => () =>
    buildSoapEnvelope({
      operation: "MeterValues",
      chargeBoxIdentity: CHARGE_BOX_IDENTITY,
      messageId: "uuid:meter-15-1",
      from: CALLBACK_URL,
      to: CENTRAL_SYSTEM_URL,
      payload: {
        connectorId: 1,
        values: [{ timestamp: "2026-06-30T12:00:00Z", value: [sample] }],
      },
    });

  it("writes the attributes a 1.5 sampled value declares", () => {
    expect(meterValues({ "#text": "1234", "@_unit": "Wh" })()).toContain(
      'unit="Wh"',
    );
  });

  it("refuses an attribute a 1.5 sampled value does not declare", () => {
    expect(meterValues({ "#text": "1234", "@_bogus": "x" })).toThrow(
      /not encoded: invalid-payload .*@_bogus/,
    );
  });

  it("refuses an element's text where the type has none", () => {
    expect(() =>
      buildSoapEnvelope({
        operation: "Heartbeat",
        chargeBoxIdentity: CHARGE_BOX_IDENTITY,
        messageId: "uuid:hb-15-1",
        from: CALLBACK_URL,
        to: CENTRAL_SYSTEM_URL,
        payload: { "#text": "stray" },
      }),
    ).toThrow(/not encoded: invalid-payload/);
  });
});

describe("OCPP 1.6 SOAP envelope parser (bidirectional DataTransfer)", () => {
  it("parses CS→CP DataTransfer request with CP namespace", () => {
    const parsed = parseSoapEnvelope(
      `<s:Envelope xmlns:s="${OCPP16_SOAP_NAMESPACES.SOAP12}" xmlns:a="${OCPP16_SOAP_NAMESPACES.WSA}" xmlns:cp="${OCPP16_SOAP_NAMESPACES.CP}"><s:Header><cp:chargeBoxIdentity>CP-001</cp:chargeBoxIdentity><a:Action s:mustUnderstand="true">/DataTransfer</a:Action><a:MessageID s:mustUnderstand="true">uuid:dt-cs-to-cp-1</a:MessageID><a:From s:mustUnderstand="true"><a:Address>${CENTRAL_SYSTEM_URL}</a:Address></a:From><a:ReplyTo s:mustUnderstand="true"><a:Address>${WSA_ANONYMOUS_ADDRESS}</a:Address></a:ReplyTo><a:To s:mustUnderstand="true">${CALLBACK_URL}</a:To></s:Header><s:Body><cp:dataTransferRequest><cp:vendorId>vendor-cs-to-cp</cp:vendorId><cp:messageId>test-msg</cp:messageId></cp:dataTransferRequest></s:Body></s:Envelope>`,
      OCPP16_DIALECT,
    );

    // Should parse successfully with CP namespace (direction-corrected)
    expect(parsed).toMatchObject({
      operation: "DataTransfer",
      kind: "request",
      action: "/DataTransfer",
      chargeBoxIdentity: CHARGE_BOX_IDENTITY,
      namespace: OCPP16_SOAP_NAMESPACES.CP,
      wrapper: "dataTransferRequest",
      payload: {
        vendorId: "vendor-cs-to-cp",
        messageId: "test-msg",
      },
    });
  });

  it("parses CP→CS DataTransfer request with CS namespace", () => {
    const parsed = parseSoapEnvelope(
      `<s:Envelope xmlns:s="${OCPP16_SOAP_NAMESPACES.SOAP12}" xmlns:a="${OCPP16_SOAP_NAMESPACES.WSA}" xmlns:cs="${OCPP16_SOAP_NAMESPACES.CS}"><s:Header><cs:chargeBoxIdentity>CP-001</cs:chargeBoxIdentity><a:Action s:mustUnderstand="true">/DataTransfer</a:Action><a:MessageID s:mustUnderstand="true">uuid:dt-cp-to-cs-1</a:MessageID><a:From s:mustUnderstand="true"><a:Address>${CALLBACK_URL}</a:Address></a:From><a:ReplyTo s:mustUnderstand="true"><a:Address>${WSA_ANONYMOUS_ADDRESS}</a:Address></a:ReplyTo><a:To s:mustUnderstand="true">${CENTRAL_SYSTEM_URL}</a:To></s:Header><s:Body><cs:dataTransferRequest><cs:vendorId>vendor-cp-to-cs</cs:vendorId></cs:dataTransferRequest></s:Body></s:Envelope>`,
      OCPP16_DIALECT,
    );

    // Should parse successfully with CS namespace (default direction)
    expect(parsed).toMatchObject({
      operation: "DataTransfer",
      kind: "request",
      action: "/DataTransfer",
      chargeBoxIdentity: CHARGE_BOX_IDENTITY,
      namespace: OCPP16_SOAP_NAMESPACES.CS,
      wrapper: "dataTransferRequest",
      payload: {
        vendorId: "vendor-cp-to-cs",
      },
    });
  });

  it("builds DataTransfer with service:cp (CS→CP direction)", () => {
    const xml = buildSoapEnvelope({
      operation: "DataTransfer",
      chargeBoxIdentity: CHARGE_BOX_IDENTITY,
      messageId: "uuid:dt-cp-override-1",
      from: CENTRAL_SYSTEM_URL,
      to: CALLBACK_URL,
      payload: {
        vendorId: "vendor-override",
        messageId: "msg-override",
      },
      service: "cp",
      dialect: OCPP16_DIALECT,
    });

    // Should use CP namespace when service:"cp" is specified
    expect(xml).toContain(`xmlns:o="${OCPP16_SOAP_NAMESPACES.CP}"`);
    expect(xml).toContain("<o:dataTransferRequest>");
    expect(xml).toContain("<o:vendorId>vendor-override</o:vendorId>");
  });
});
