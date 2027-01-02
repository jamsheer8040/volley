import type { Category } from './inventory.ts';

// Free passes from the committee. Each one is for one gate, like every other ticket.
// VIP is only the stored name of the COMPLIMENTARY PASS. People never see it.
export const passes = ['ELITE', 'VIP'] as const;
export type Pass = typeof passes[number];
export const guestGates = ['Gallery', 'Chair'] as const;
export type GuestGate = typeof guestGates[number];
export const passNames: Record<Pass, string> = { ELITE: 'ELITE PASS', VIP: 'COMPLIMENTARY PASS' };
export const passRules: Record<Pass, string> = {
  ELITE: 'One entry on every match day.',
  VIP: 'One entry in the whole tournament, on any one match day.',
};
export const passGates: Record<Pass, readonly GuestGate[]> = { ELITE: ['Chair'], VIP: guestGates };
export const isPass = (value: unknown): value is Pass => passes.some((pass) => pass === value);

// What a ticket is called in the office and on the customer's page.
export const ticketName = ({ pass, category, type }: { pass: Pass | null; category: Category; type: 'daily' | 'season' }) =>
  pass ? `${passNames[pass]} (${category})` : `${category} ${type === 'daily' ? 'daily ticket' : 'season pass'}`;
