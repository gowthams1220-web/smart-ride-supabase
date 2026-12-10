-- Cleans demo passenger name -> 'Passenger', deletes demo drivers, and clears test/fake ride history.
-- Run this in Supabase > SQL Editor > New query.

DELETE FROM "Ride";

UPDATE "User"
SET "name" = 'Passenger'
WHERE "id" = 'demo_passenger'
   OR "email" = 'passenger@smartride.demo'
   OR "name" = 'Demo Passenger';

DELETE FROM "User"
WHERE "id" IN ('demo_driver_1', 'demo_driver_2')
   OR ("role" = 'DRIVER' AND "email" LIKE '%@smartride.demo');
