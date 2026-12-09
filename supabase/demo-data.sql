-- Optional demo accounts. Password for all three: smartride123
-- Run this in Supabase SQL Editor ONLY if you want the demo accounts. Delete these users before real use.
INSERT INTO "User" ("id","email","phone","name","passwordHash","role","vehicleModel","vehicleColor","vehiclePlate","upiId") VALUES
 ('demo_passenger','passenger@smartride.demo','+919000000010','Demo Passenger','d89091ec0c59e14aa9920eac1facee72:16e2294b81d990b4f5a35236fe0f0c0f30f62ec5dadada79fa5f27d5637c32183ac7a83e55073cf5bed044248e64f88cd5ed6cab0616e67b494531d8d4281392','PASSENGER',NULL,NULL,NULL,NULL),
 ('demo_driver_1','driver1@smartride.demo','+919000000001','Ravi Kumar','d89091ec0c59e14aa9920eac1facee72:16e2294b81d990b4f5a35236fe0f0c0f30f62ec5dadada79fa5f27d5637c32183ac7a83e55073cf5bed044248e64f88cd5ed6cab0616e67b494531d8d4281392','DRIVER','Maruti Swift Dzire','White','TN63 AB 1234','ravi.driver@okaxis'),
 ('demo_driver_2','driver2@smartride.demo','+919000000002','Meena Devi','d89091ec0c59e14aa9920eac1facee72:16e2294b81d990b4f5a35236fe0f0c0f30f62ec5dadada79fa5f27d5637c32183ac7a83e55073cf5bed044248e64f88cd5ed6cab0616e67b494531d8d4281392','DRIVER','Toyota Etios','Silver','TN63 CD 5678','meena.driver@okicici')
ON CONFLICT ("email") DO NOTHING;
INSERT INTO "TrustedContact" ("id","userId","name","phone") VALUES
 ('demo_contact_1','demo_passenger','Mother','+919000000020'),
 ('demo_contact_2','demo_passenger','Best Friend','+919000000021')
ON CONFLICT ("id") DO NOTHING;
