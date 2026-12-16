import type { RowDataPacket } from 'mysql2/promise';
import { recordAudit } from './audit.ts';
import { database, eventId, inTransaction, type EventChoice } from './db.ts';
import { whatsappNumber } from './whatsapp.ts';

export type OrderMode = 'ONLINE' | 'WHATSAPP';
export type PaymentSettings = { mode: OrderMode; whatsapp: string | null; upiId: string | null; upiName: string | null };

const columns = 'order_mode AS mode, whatsapp_number AS whatsapp, upi_id AS upiId, upi_name AS upiName';

export async function readPaymentSettings(event: EventChoice = 'live'): Promise<PaymentSettings | null> {
  const [[row]] = await database().query<(RowDataPacket & PaymentSettings)[]>(`SELECT ${columns} FROM tournaments WHERE id = ${eventId(event)}`);
  return row ? { ...row } : null;
}

export function parsePaymentSettings(body: Record<string, unknown>): { settings: PaymentSettings } | { error: string } {
  const field = (value: unknown) => typeof value === 'string' ? value.trim() : '';
  const { mode } = body;
  if (mode !== 'ONLINE' && mode !== 'WHATSAPP') return { error: 'Choose how customers pay.' };
  const number = field(body.whatsapp), upiId = field(body.upiId), upiName = field(body.upiName);
  const whatsapp = number && /^[+\d ()-]+$/.test(number) ? whatsappNumber(number) : '';
  if ((number || mode === 'WHATSAPP') && !/^[1-9]\d{9,14}$/.test(whatsapp)) return { error: 'Enter a valid WhatsApp number.' };
  if (upiId && (upiId.length > 100 || !/^[\w.-]{2,}@[A-Za-z][A-Za-z0-9.-]+$/.test(upiId))) return { error: 'Enter a valid UPI ID, such as name@bank.' };
  if (upiName.length > 100 || /[\x00-\x1f\x7f]/.test(upiName)) return { error: 'Enter a shorter UPI account name.' };
  return { settings: { mode, whatsapp: whatsapp || null, upiId: upiId || null, upiName: upiName || null } };
}

// New bookings follow the new setting at once. Bookings already made keep the way they started.
export async function savePaymentSettings(staffId: number, settings: PaymentSettings, event: EventChoice = 'live') {
  return await inTransaction(async (connection) => {
    const [[row]] = await connection.query<RowDataPacket[]>(`SELECT id, ${columns} FROM tournaments WHERE id = ${eventId(event)} FOR UPDATE`);
    if (!row) return false;
    const { id, ...before } = row;
    await connection.execute('UPDATE tournaments SET order_mode = ?, whatsapp_number = ?, upi_id = ?, upi_name = ? WHERE id = ?',
      [settings.mode, settings.whatsapp, settings.upiId, settings.upiName, id]);
    await recordAudit(connection, staffId, 'payment_settings_changed', { event: id, before, after: settings });
    return true;
  });
}
