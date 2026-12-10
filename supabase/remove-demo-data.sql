-- Removes seeded demo passenger/driver accounts and any test rides attached to them.
-- Run this in Supabase > SQL Editor > New query.

DELETE FROM "Ride"
WHERE "passengerId" IN (
  SELECT "id" FROM "User" WHERE "id" IN ('demo_passenger', 'demo_driver_1', 'demo_driver_2')
     OR "email" LIKE '%@smartride.demo'
)
OR "driverId" IN (
  SELECT "id" FROM "User" WHERE "id" IN ('demo_passenger', 'demo_driver_1', 'demo_driver_2')
     OR "email" LIKE '%@smartride.demo'
);

DELETE FROM "TrustedContact"
WHERE "userId" IN (
  SELECT "id" FROM "User" WHERE "id" = 'demo_passenger' OR "email" LIKE '%@smartride.demo'
);

DELETE FROM "User"
WHERE "id" IN ('demo_passenger', 'demo_driver_1', 'demo_driver_2')
   OR "email" LIKE '%@smartride.demo';
