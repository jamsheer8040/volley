import { databaseBackup } from '../../../../src/backup.ts';
import { asAdmin } from '../../../../src/staff.ts';

// The file holds every buyer and every account, so normal admins cannot download it.
export const POST = (request: Request) => asAdmin(request, async (staffId, role) => {
  if (role !== 'SUPER_ADMIN') return Response.json({ error: 'Only a super admin can download a backup.' }, { status: 403 });
  try {
    const { file, name } = await databaseBackup(staffId);
    return new Response(new Uint8Array(file), { headers: { 'Content-Type': 'application/gzip', 'Content-Disposition': `attachment; filename="${name}"` } });
  } catch (error) {
    console.error('Backup failed:', error instanceof Error ? error.message : error);
    return Response.json({ error: 'The backup could not be made. Nothing was changed. Try again.' }, { status: 500 });
  }
});
