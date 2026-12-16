// Does the same as the test event buttons on the admin page, for local setups.
import { database } from '../src/db.ts';
import { disableTestEvent, startTestEvent } from '../src/events.ts';
import { testPaymentsEnabled } from '../src/test-payments.ts';

try {
  const action = process.argv[2];
  if (!testPaymentsEnabled()) throw new Error('This command only works on a local test setup. Use the admin page instead.');
  if (action !== 'on' && action !== 'off') throw new Error('Use "npm run test:event on" or "npm run test:event off".');
  const { error, name } = await (action === 'on' ? startTestEvent() : disableTestEvent());
  if (error) throw new Error(error);
  console.log('Now on the website: ' + name);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await database().end();
}
