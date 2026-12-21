-- Seed of the suite's CitrineOS peer (#1172). Run by seed.sh after the server has
-- migrated the database. :cp is the station id the suite connects as.
--
-- Tokens: the four roles the cert201 templates name in csmsExpectations.tokens,
-- as hexadecimal ISO14443 tokens (8 or 14 hex digits, the form CitrineOS accepts for
-- that type). profile.yaml maps the roles to these values. CitrineOS answers
-- Authorize with the stored status, so Expired is a status, not a date in the past.
-- Tenant 1 is the default tenant the migrations create.
--
-- The valid token has concurrentTransaction = true. The suite runs every template on
-- the same station with the same valid token and a template does not always end its
-- transaction on the CSMS side; without the flag CitrineOS answers the next
-- TransactionEvent with ConcurrentTx for a token that "already has a transaction", and
-- the station (rightly) stops it.
INSERT INTO "Authorizations" ("idToken", "idTokenType", "status", "concurrentTransaction", "isPrepaid", "tenantId", "createdAt", "updatedAt")
VALUES
  ('A0B1C2D3', 'ISO14443', 'Accepted', true,  false, 1, now(), now()),
  ('A0B1C2D4', 'ISO14443', 'Invalid',  false, false, 1, now(), now()),
  ('A0B1C2D5', 'ISO14443', 'Expired',  false, false, 1, now(), now()),
  ('A0B1C2D6', 'ISO14443', 'Blocked',  false, false, 1, now(), now())
ON CONFLICT ("idToken", "idTokenType", "tenantId") DO UPDATE
  SET "status" = EXCLUDED."status", "concurrentTransaction" = EXCLUDED."concurrentTransaction", "updatedAt" = now();

-- EVSE 1, as the device model of the station would hold it after a base report.
-- ReserveNow stores the reservation first and looks this row up (EvseTypes with the
-- OCPP evse id and no connector); without it CitrineOS logs "Could not find evse with
-- id 1", sends nothing and the station never gets the ReserveNow. The simulator's
-- StatusNotification does not create it.
INSERT INTO "EvseTypes" ("id", "connectorId", "tenantId", "createdAt", "updatedAt")
VALUES (1, NULL, 1, now(), now())
ON CONFLICT DO NOTHING;

-- Reservation 999 of the station: cert201-cancel-reservation-rejected cancels an id
-- that "does not exist" and expects the station's Rejected; CitrineOS sends no
-- CancelReservation for an id it does not hold, so the template would wait. The row
-- exists for that, nothing else uses id 999.
INSERT INTO "Reservations" ("id", "ocppConnectionName", "expiryDateTime", "reserveStatus", "isActive", "idToken", "tenantId", "createdAt", "updatedAt")
VALUES
  (999, :'cp', now() + interval '1 day', 'Accepted', true, '{"idToken": "A0B1C2D3", "type": "ISO14443"}', 1, now(), now())
ON CONFLICT ("ocppConnectionName", "tenantId", "id") DO NOTHING;
