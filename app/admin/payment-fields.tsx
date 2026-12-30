'use client';

import { useState } from 'react';

// How the organizer received the money. Used for WhatsApp orders and for tickets sold directly.
export default function PaymentFields({ totalPaise, first = 'cash' }: { totalPaise: number; first?: 'cash' | 'upi' }) {
  const [method, setMethod] = useState<string>(first);
  return (
    <div className="admin-cols">
      <label>Received by<select name="method" value={method} onChange={(event) => setMethod(event.target.value)}>
        <option value="cash">Cash</option><option value="upi">UPI</option><option value="bank">Bank transfer</option>
      </select></label>
      <label>Amount received (₹)<input name="amount" type="number" min="0.01" step="0.01" required placeholder={totalPaise ? String(totalPaise / 100) : ''} /></label>
      {method !== 'cash' && <label>{method === 'upi' ? 'UPI reference, 12 digits (UTR)' : 'Bank reference (UTR)'}
        <input name="reference" required maxLength={40} autoComplete="off" inputMode={method === 'upi' ? 'numeric' : 'text'} /></label>}
    </div>
  );
}

export const paymentFrom = (form: FormData) => ({
  method: form.get('method'), reference: form.get('reference'), amountPaise: Math.round(Number(form.get('amount')) * 100),
});
