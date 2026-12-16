import type { PoolConnection } from 'mysql2/promise';

// Never put ticket codes, private links or passwords in the details.
export async function recordAudit(connection: PoolConnection, staffId: number, action: string, details: object, holdId: string | null = null) {
  await connection.execute(
    'INSERT INTO audit_log (staff_id, action, details, hold_id, created_at) VALUES (?, ?, ?, ?, UTC_TIMESTAMP(3))',
    [staffId, action, JSON.stringify(details), holdId],
  );
}
