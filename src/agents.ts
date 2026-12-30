import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { recordAudit } from './audit.ts';
import { couponCategory, couponTypes } from './coupons.ts';
import { database, inTransaction } from './db.ts';
import { parseMobile } from './guest-checkout.ts';

// Agents sell printed paper coupons from numbered books. Only the QR ticket issued for a coupon opens the gate, see sellFromCoupons.
export type Leader = { id: number; name: string; mobile: string | null };
export type Agent = Leader & { leaderId: number };
// Who bought a coupon: from the booking once it has a QR ticket, and before that from what an admin saved.
export type Buyer = { name: string; mobile: string };
export type Book = { id: number; agentId: number; pricePaise: number; number: number; first: number; last: number; sold: number[]; issued: number[]; bookings: Record<number, string>; buyers: Record<number, Buyer> };
// What a person issuing tickets needs: the buyers, but no mobile numbers of agents and no money.
export type CouponAgent = { id: number; name: string; leader: string; books: Omit<Book, 'agentId'>[] };
export type AgentPayment = { id: string; agentId: number; amountPaise: number; note: string; staff: string; receivedAt: string; booking: string | null };
export type AgentData = { leaders: Leader[]; agents: Agent[]; books: Book[]; payments: AgentPayment[] };
type Result = { ok: true } | { error: string };
type Body = Record<string, unknown>;

const maxCoupons = 200;
const maxPaise = 4_000_000_000;

// Stops the change and undoes what was already saved in it. The message is shown to the admin.
class Refused extends Error {}
const refuse = (message: string): never => { throw new Refused(message); };

const whole = (value: unknown, message: string, max = 1_000_000): number =>
  typeof value === 'number' && Number.isInteger(value) && value > 0 && value <= max ? value : refuse(message);
const readName = (value: unknown, who: string) => {
  const name = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
  return name && name.length <= 100 ? name : refuse(`Enter the ${who}'s name.`);
};
// The number can be left out, because the paper list does not have one for everybody.
const readMobile = (value: unknown) => {
  const text = typeof value === 'string' ? value.trim() : '';
  return !text || text === '-' ? null : parseMobile(text) ?? refuse(`${text.slice(0, 30)} is not a valid 10-digit mobile number.`);
};
// Both are needed, so the ticket can later be issued without typing. Leaving both empty takes the buyer off the coupon.
const readBuyer = (coupon: number, row: Body): Buyer | null => {
  const name = typeof row.name === 'string' ? row.name.trim().replace(/\s+/g, ' ') : '', mobile = typeof row.mobile === 'string' ? row.mobile.trim() : '';
  if (!name && !mobile) return null;
  if (!name || name.length > 120 || /[\x00-\x1f\x7f]/.test(name)) refuse(`Coupon ${coupon}: enter the buyer's name.`);
  return { name, mobile: parseMobile(mobile) ?? refuse(`Coupon ${coupon}: enter a valid 10-digit mobile number.`) };
};
const readBook = (body: Body) => {
  const pricePaise = whole(body.price, 'Enter the coupon price in whole rupees.', maxPaise / 100) * 100;
  if (!couponCategory(pricePaise)) refuse(`Coupons cost ${couponTypes.map((type) => '₹' + type.pricePaise / 100).join(' or ')}.`);
  const number = whole(body.number, 'Enter the book number.');
  const first = whole(body.first, 'Enter the first coupon number.'), last = whole(body.last, 'Enter the last coupon number.');
  if (last < first) refuse('The last coupon number must be after the first.');
  if (last - first >= maxCoupons) refuse(`A book can have up to ${maxCoupons} coupons. Check the first and last number.`);
  return { pricePaise, number, first, last };
};

// Finds the coupon "c" of each row in "tickets". A booking for several coupons gives its first ticket the lowest coupon number, and so on.
// The price is part of the name, because both prices have books with the same numbers.
export const withCoupon = `
  LEFT JOIN (SELECT sc.hold_id AS holdId, sc.coupon, CONCAT(sc.coupon, ' (₹', FORMAT(ab.price_paise / 100, 0), ')') AS name, a.id AS agentId, a.name AS agent,
      ROW_NUMBER() OVER (PARTITION BY sc.hold_id ORDER BY sc.coupon) AS sequence
    FROM agent_sold_coupons AS sc JOIN agent_books AS ab ON ab.id = sc.book_id JOIN agents AS a ON a.id = ab.agent_id WHERE sc.hold_id IS NOT NULL) AS c
    ON c.holdId = tickets.hold_id AND c.sequence = tickets.sequence`;

export async function readAgents(): Promise<AgentData> {
  const db = database();
  const [[leaders], [agents], [books], [sold], [payments]] = await Promise.all([
    db.query<(RowDataPacket & Leader)[]>('SELECT id, name, mobile FROM agent_leaders ORDER BY id'),
    db.query<(RowDataPacket & Agent)[]>('SELECT id, leader_id AS leaderId, name, mobile FROM agents ORDER BY id'),
    db.query<(RowDataPacket & Omit<Book, 'sold' | 'issued' | 'bookings' | 'buyers'>)[]>('SELECT id, agent_id AS agentId, price_paise AS pricePaise, number, first_coupon AS first, last_coupon AS last FROM agent_books ORDER BY price_paise, number'),
    db.query<(RowDataPacket & { bookId: number; coupon: number; booking: string | null; name: string | null; mobile: string | null })[]>(`
      SELECT s.book_id AS bookId, s.coupon, b.reference AS booking, COALESCE(cg.name, s.buyer_name) AS name, COALESCE(cg.mobile, s.buyer_mobile) AS mobile
      FROM agent_sold_coupons AS s LEFT JOIN bookings AS b ON b.hold_id = s.hold_id LEFT JOIN checkout_guests AS cg ON cg.hold_id = s.hold_id ORDER BY s.book_id, s.coupon`),
    db.query<(RowDataPacket & AgentPayment)[]>(`SELECT p.id, p.agent_id AS agentId, p.amount_paise AS amountPaise, p.note, staff.email AS staff, p.received_at AS receivedAt, b.reference AS booking
      FROM agent_payments AS p JOIN staff ON staff.id = p.staff_id LEFT JOIN bookings AS b ON b.hold_id = p.hold_id ORDER BY p.received_at, p.id`),
  ]);
  const byBook = new Map(books.map(({ id }) => [id, { sold: [] as number[], issued: [] as number[], bookings: {} as Record<number, string>, buyers: {} as Record<number, Buyer> }]));
  for (const { bookId, coupon, booking, name, mobile } of sold) {
    const book = byBook.get(bookId);
    book?.sold.push(coupon);
    if (book && booking) { book.issued.push(coupon); book.bookings[coupon] = booking; }
    if (book && name && mobile) book.buyers[coupon] = { name, mobile };
  }
  return {
    leaders, agents,
    books: books.map((book) => ({ ...book, ...byBook.get(book.id)! })),
    payments: payments.map((payment) => ({ ...payment, receivedAt: payment.receivedAt.replace(' ', 'T') + 'Z' })),
  };
}

export async function couponAgents(): Promise<CouponAgent[]> {
  const { leaders, agents, books } = await readAgents();
  return agents.map(({ id, name, leaderId }) => ({
    id, name, leader: leaders.find((leader) => leader.id === leaderId)?.name ?? '',
    books: books.filter(({ agentId }) => agentId === id).map(({ agentId: _, ...book }) => book),
  })).filter(({ books: own }) => own.length);
}

const find = async (connection: PoolConnection, table: 'agent_leaders' | 'agents' | 'agent_books', id: unknown, missing: string) => {
  const [[row]] = await connection.execute<RowDataPacket[]>(`SELECT * FROM ${table} WHERE id = ? FOR UPDATE`, [whole(id, missing, Number.MAX_SAFE_INTEGER)]);
  return row ?? refuse(missing);
};
const findLeader = (connection: PoolConnection, id: unknown) => find(connection, 'agent_leaders', id, 'Choose a team leader.');
const findAgent = (connection: PoolConnection, id: unknown) => find(connection, 'agents', id, 'This agent is no longer in the list. Refresh the page.');
const findBook = (connection: PoolConnection, id: unknown) => find(connection, 'agent_books', id, 'This book is no longer in the list. Refresh the page.');

async function addBook(connection: PoolConnection, agentId: number, { pricePaise, number, first, last }: ReturnType<typeof readBook>) {
  const [[clash]] = await connection.execute<RowDataPacket[]>(`
    SELECT b.number, b.first_coupon AS first, b.last_coupon AS last, a.name FROM agent_books AS b JOIN agents AS a ON a.id = b.agent_id
    WHERE b.price_paise = ? AND (b.number = ? OR (b.first_coupon <= ? AND b.last_coupon >= ?)) LIMIT 1
  `, [pricePaise, number, last, first]);
  if (clash) refuse(`₹${pricePaise / 100} Book ${number} (${first}–${last}) clashes with Book ${clash.number} (${clash.first}–${clash.last}), which ${clash.name} already has.`);
  const [{ insertId }] = await connection.execute<ResultSetHeader>(
    'INSERT INTO agent_books (agent_id, price_paise, number, first_coupon, last_coupon) VALUES (?, ?, ?, ?, ?)', [agentId, pricePaise, number, first, last]);
  return insertId;
}

// One line per book: leader, agent, mobile, price, book, first coupon, last coupon. Only for an empty list, so it cannot run twice.
async function loadList(connection: PoolConnection, text: unknown) {
  if (typeof text !== 'string' || text.length > 200_000) return refuse('Choose the agent list file.');
  const [[any]] = await connection.query<RowDataPacket[]>('SELECT 1 FROM agent_leaders LIMIT 1');
  if (any) refuse('The list already has agents. Add new ones by hand.');
  const leaders = new Map<string, number>(), agents = new Map<string, { id: number; mobile: string | null }>();
  let books = 0;
  for (const [index, line] of text.replace(/^\ufeff/, '').split(/\r?\n/).entries()) {
    const cells = line.split(',').map((cell) => cell.trim().replace(/^"(.*)"$/, '$1').trim());
    if (!cells.some(Boolean) || (index === 0 && cells[0].toLowerCase() === 'leader')) continue;
    try {
      if (cells.length !== 7) refuse('This line needs 7 columns: leader, agent, mobile, price, book, first coupon, last coupon.');
      const leader = readName(cells[0], 'team leader'), name = readName(cells[1], 'agent'), mobile = readMobile(cells[2]);
      const [price, number, first, last] = cells.slice(3).map(Number);
      const book = readBook({ price, number, first, last });
      const leaderKey = leader.toLowerCase(), key = leaderKey + '\n' + name.toLowerCase();
      if (!leaders.has(leaderKey)) {
        const [{ insertId }] = await connection.execute<ResultSetHeader>('INSERT INTO agent_leaders (name) VALUES (?)', [leader]);
        leaders.set(leaderKey, insertId);
      }
      const known = agents.get(key);
      if (known && known.mobile !== mobile) refuse(`${name} has two different mobile numbers.`);
      if (!known) {
        const [{ insertId }] = await connection.execute<ResultSetHeader>('INSERT INTO agents (leader_id, name, mobile) VALUES (?, ?, ?)', [leaders.get(leaderKey)!, name, mobile]);
        agents.set(key, { id: insertId, mobile });
      }
      await addBook(connection, agents.get(key)!.id, book);
      books++;
    } catch (error) {
      if (error instanceof Refused) refuse(`Line ${index + 1}: ${error.message} Nothing was saved.`);
      throw error;
    }
  }
  if (!books) refuse('The file has no books in it.');
  return { leaders: leaders.size, agents: agents.size, books };
}

const actions: Record<string, (connection: PoolConnection, body: Body, staffId: number) => Promise<object>> = {
  load: (connection, { text }) => loadList(connection, text),

  async leader(connection, body) {
    const values = [readName(body.name, 'team leader'), readMobile(body.mobile)];
    if (body.id === undefined) {
      const [{ insertId }] = await connection.execute<ResultSetHeader>('INSERT INTO agent_leaders (name, mobile) VALUES (?, ?)', values);
      return { leaderId: insertId };
    }
    const { id } = await findLeader(connection, body.id);
    await connection.execute('UPDATE agent_leaders SET name = ?, mobile = ? WHERE id = ?', [...values, id]);
    return { leaderId: id };
  },

  async agent(connection, body) {
    const values = [(await findLeader(connection, body.leaderId)).id, readName(body.name, 'agent'), readMobile(body.mobile)];
    if (body.id === undefined) {
      const [{ insertId }] = await connection.execute<ResultSetHeader>('INSERT INTO agents (leader_id, name, mobile) VALUES (?, ?, ?)', values);
      return { agentId: insertId };
    }
    const { id } = await findAgent(connection, body.id);
    await connection.execute('UPDATE agents SET leader_id = ?, name = ?, mobile = ? WHERE id = ?', [...values, id]);
    return { agentId: id };
  },

  async book(connection, body) {
    const agent = await findAgent(connection, body.agentId), book = readBook(body);
    return { bookId: await addBook(connection, agent.id, book), agentId: agent.id, ...book };
  },

  // The page sends only what changed, so two admins working on one book do not undo each other.
  async sold(connection, body) {
    const book = await findBook(connection, body.bookId);
    const list = (value: unknown): unknown[] => Array.isArray(value) && value.length <= maxCoupons ? value : refuse('Choose the coupons again.');
    const inBook = (coupon: unknown) => {
      const number = whole(coupon, 'Choose the coupons again.');
      return number >= book.first_coupon && number <= book.last_coupon ? number : refuse(`Coupon ${number} is not in this book.`);
    };
    const added = list(body.added).map(inBook), removed = list(body.removed).map(inBook);
    const buyers = list(body.buyers ?? []).map((value) => {
      const row = (value ?? {}) as Body, coupon = inBook(row.coupon);
      return { coupon, buyer: readBuyer(coupon, row) };
    });
    const changed = [...removed, ...buyers.map(({ coupon }) => coupon)];
    if (changed.length) {
      const [[issued]] = await connection.query<RowDataPacket[]>('SELECT coupon FROM agent_sold_coupons WHERE book_id = ? AND coupon IN (?) AND hold_id IS NOT NULL LIMIT 1', [book.id, changed]);
      if (issued) refuse(`Coupon ${issued.coupon} has a QR ticket. Cancel that booking first.`);
    }
    for (const coupon of added) await connection.execute('INSERT IGNORE INTO agent_sold_coupons (book_id, coupon) VALUES (?, ?)', [book.id, coupon]);
    // A coupon with a buyer is a sold coupon.
    for (const { coupon, buyer } of buyers) {
      if (buyer) await connection.execute('INSERT INTO agent_sold_coupons (book_id, coupon, buyer_name, buyer_mobile) VALUES (?, ?, ?, ?) AS new ON DUPLICATE KEY UPDATE buyer_name = new.buyer_name, buyer_mobile = new.buyer_mobile', [book.id, coupon, buyer.name, buyer.mobile]);
      else await connection.execute('UPDATE agent_sold_coupons SET buyer_name = NULL, buyer_mobile = NULL WHERE book_id = ? AND coupon = ?', [book.id, coupon]);
    }
    if (removed.length) {
      const [[named]] = await connection.query<RowDataPacket[]>('SELECT coupon FROM agent_sold_coupons WHERE book_id = ? AND coupon IN (?) AND buyer_name IS NOT NULL LIMIT 1', [book.id, removed]);
      if (named) refuse(`Coupon ${named.coupon} has a buyer's name. Clear the name first.`);
    }
    for (const coupon of removed) await connection.execute('DELETE FROM agent_sold_coupons WHERE book_id = ? AND coupon = ?', [book.id, coupon]);
    // The history says which coupons changed, without the personal details.
    return { bookId: book.id, added, removed, named: buyers.filter(({ buyer }) => buyer).map(({ coupon }) => coupon), cleared: buyers.filter(({ buyer }) => !buyer).map(({ coupon }) => coupon) };
  },

  async payment(connection, body, staffId) {
    const agent = await findAgent(connection, body.agentId);
    const amountPaise = whole(body.amount, 'Enter the amount in whole rupees.', maxPaise / 100) * 100;
    const note = typeof body.note === 'string' ? body.note.trim() : '';
    if (note.length > 120) refuse('Keep the note under 120 letters.');
    if (typeof body.id !== 'string' || !/^[0-9a-f-]{36}$/.test(body.id)) return refuse('Refresh the page and try again.');
    await connection.execute('INSERT IGNORE INTO agent_payments (id, agent_id, amount_paise, note, staff_id, received_at) VALUES (?, ?, ?, ?, ?, UTC_TIMESTAMP(3))', [body.id, agent.id, amountPaise, note, staffId]);
    return { paymentId: body.id, agentId: agent.id, amountPaise };
  },

  async removePayment(connection, { id }) {
    const [[payment]] = await connection.execute<RowDataPacket[]>('SELECT agent_id AS agentId, amount_paise AS amountPaise, note, hold_id AS holdId FROM agent_payments WHERE id = ? FOR UPDATE', [String(id)]);
    if (!payment) return refuse('This payment was already removed.');
    // A ticket is given only for money that was received, so its payment cannot be taken away on its own.
    if (payment.holdId) refuse('This money belongs to a QR ticket. Cancel that booking instead.');
    await connection.execute('DELETE FROM agent_payments WHERE id = ?', [String(id)]);
    return { paymentId: id, ...payment };
  },

  async removeBook(connection, { id }) {
    const book = await findBook(connection, id);
    const [[sold]] = await connection.execute<RowDataPacket[]>('SELECT 1 FROM agent_sold_coupons WHERE book_id = ? LIMIT 1', [book.id]);
    if (sold) refuse('This book has sold coupons. Untick them first if the book was added by mistake.');
    await connection.execute('DELETE FROM agent_books WHERE id = ?', [book.id]);
    return { agentId: book.agent_id, pricePaise: book.price_paise, number: book.number };
  },

  async removeAgent(connection, { id }) {
    const agent = await findAgent(connection, id);
    const [[used]] = await connection.execute<RowDataPacket[]>('SELECT 1 FROM agent_books WHERE agent_id = ? UNION SELECT 1 FROM agent_payments WHERE agent_id = ? LIMIT 1', [agent.id, agent.id]);
    if (used) refuse('This agent still has books or payments. Remove those first.');
    await connection.execute('DELETE FROM agents WHERE id = ?', [agent.id]);
    return { agentId: agent.id, name: agent.name };
  },

  async removeLeader(connection, { id }) {
    const leader = await findLeader(connection, id);
    const [[used]] = await connection.execute<RowDataPacket[]>('SELECT 1 FROM agents WHERE leader_id = ? LIMIT 1', [leader.id]);
    if (used) refuse('This team leader still has agents. Move them to another leader first.');
    await connection.execute('DELETE FROM agent_leaders WHERE id = ?', [leader.id]);
    return { leaderId: leader.id, name: leader.name };
  },
};

export async function changeAgents(staffId: number, body: Body): Promise<Result> {
  const { action } = body;
  if (typeof action !== 'string' || !Object.hasOwn(actions, action)) return { error: 'Choose a change.' };
  try {
    await inTransaction(async (connection) => {
      // One change at a time, so two admins cannot give out the same book or coupon numbers together.
      await connection.query("SELECT id FROM tournaments ORDER BY id LIMIT 1 FOR UPDATE");
      await recordAudit(connection, staffId, 'agents_' + action, await actions[action](connection, body, staffId));
    });
  } catch (error) {
    if (error instanceof Refused) return { error: error.message };
    if ((error as { code?: string }).code === 'ER_DUP_ENTRY') return { error: 'This name is already in the list.' };
    throw error;
  }
  return { ok: true };
}
