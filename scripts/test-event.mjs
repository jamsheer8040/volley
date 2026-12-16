// Switches between the real event and a separate test event that takes place today.
import { database, inTransaction } from '../src/db.ts';
import { localDate } from '../src/schedule.ts';
import { testPaymentsEnabled } from '../src/test-payments.ts';

const testName = 'TEST EVENT - today';
const action = process.argv[2];

async function turnOn(connection) {
  const [[real]] = await connection.execute('SELECT id, time_zone AS timeZone FROM tournaments WHERE name <> ? ORDER BY active DESC, id DESC LIMIT 1 FOR UPDATE', [testName]);
  if (!real) throw new Error('Create the real tournament first.');
  // Two days, so a ticket for the wrong day and a season pass can be tested too.
  const today = localDate(new Date(), real.timeZone);
  const tomorrow = new Date(Date.parse(today) + 86_400_000).toISOString().slice(0, 10);
  const [[existing]] = await connection.execute('SELECT id FROM tournaments WHERE name = ? AND start_date = ?', [testName, today]);
  await connection.query('UPDATE tournaments SET active = FALSE WHERE active');
  if (existing) await connection.execute('UPDATE tournaments SET active = TRUE WHERE id = ?', [existing.id]);
  else {
    const [{ insertId }] = await connection.execute(`
      INSERT INTO tournaments (name, venue, time_zone, start_date, end_date, order_mode, whatsapp_number, upi_id, upi_name)
      SELECT ?, venue, time_zone, ?, ?, order_mode, whatsapp_number, upi_id, upi_name FROM tournaments WHERE id = ?
    `, [testName, today, tomorrow, real.id]);
    for (const date of [today, tomorrow]) {
      // No closing time, so testing works at any hour.
      const [day] = await connection.execute("INSERT INTO match_days (tournament_id, local_date, status) VALUES (?, ?, 'PUBLISHED')", [insertId, date]);
      await connection.execute(`
        INSERT INTO match_day_inventory (match_day_id, category, capacity, printed_reserved, daily_price_paise, daily_sales_open)
        SELECT ?, category, 50, 0, daily_price_paise, TRUE FROM match_day_inventory
        WHERE match_day_id = (SELECT id FROM match_days WHERE tournament_id = ? ORDER BY local_date LIMIT 1)
      `, [day.insertId, real.id]);
    }
    await connection.execute(`
      INSERT INTO season_products (tournament_id, category, price_paise, sales_open)
      SELECT ?, category, price_paise, TRUE FROM season_products WHERE tournament_id = ?
    `, [insertId, real.id]);
  }
  return `Test event is on for ${today} and ${tomorrow}.`;
}

async function turnOff(connection) {
  const [[real]] = await connection.execute('SELECT id, name FROM tournaments WHERE name <> ? ORDER BY active DESC, id DESC LIMIT 1 FOR UPDATE', [testName]);
  if (!real) throw new Error('There is no real tournament to switch back to.');
  await connection.query('UPDATE tournaments SET active = FALSE WHERE active');
  await connection.execute('UPDATE tournaments SET active = TRUE WHERE id = ?', [real.id]);
  return `Back to ${real.name}.`;
}

try {
  if (!testPaymentsEnabled()) throw new Error('Test events only work on a local test setup.');
  if (action !== 'on' && action !== 'off') throw new Error('Use "npm run test:event on" or "npm run test:event off".');
  console.log(await inTransaction(action === 'on' ? turnOn : turnOff));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await database().end();
}
