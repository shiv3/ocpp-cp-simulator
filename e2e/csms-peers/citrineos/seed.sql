-- Seed of the suite's CitrineOS peer (#1172). Run by seed.sh after the server has
-- migrated the database. :cp is the station id the suite connects as.
--
-- Tokens: the four roles the cert201 templates name in csmsExpectations.tokens,
-- as hexadecimal ISO14443 tokens (8 or 14 hex digits, the form CitrineOS accepts for
-- that type). profile.yaml maps the roles to these values. CitrineOS answers
-- Authorize with the stored status, so Expired is a status, not a date in the past.
-- Tenant 1 is the default tenant the migrations create.
INSERT INTO "Authorizations" ("idToken", "idTokenType", "status", "isPrepaid", "tenantId", "createdAt", "updatedAt")
VALUES
  ('A0B1C2D3', 'ISO14443', 'Accepted', false, 1, now(), now()),
  ('A0B1C2D4', 'ISO14443', 'Invalid',  false, 1, now(), now()),
  ('A0B1C2D5', 'ISO14443', 'Expired',  false, 1, now(), now()),
  ('A0B1C2D6', 'ISO14443', 'Blocked',  false, 1, now(), now())
ON CONFLICT ("idToken", "idTokenType", "tenantId") DO UPDATE SET "status" = EXCLUDED."status", "updatedAt" = now();

-- Reservation 999 of the station: cert201-cancel-reservation-rejected cancels an id
-- that "does not exist" and expects the station's Rejected; CitrineOS sends no
-- CancelReservation for an id it does not hold, so the template would wait. The row
-- exists for that, nothing else uses id 999.
INSERT INTO "Reservations" ("id", "ocppConnectionName", "expiryDateTime", "reserveStatus", "isActive", "idToken", "tenantId", "createdAt", "updatedAt")
VALUES
  (999, :'cp', now() + interval '1 day', 'Accepted', true, '{"idToken": "A0B1C2D3", "type": "ISO14443"}', 1, now(), now())
ON CONFLICT ("ocppConnectionName", "tenantId", "id") DO NOTHING;
