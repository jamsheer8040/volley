import { database } from '../src/db.ts';
import { reconcilePending } from '../src/payments.ts';

try {
  const { checked, failed } = await reconcilePending();
  console.log(`Checked ${checked} unpaid bookings, ${failed} could not be checked.`);
  if (failed) process.exitCode = 1;
} finally {
  await database().end();
}
