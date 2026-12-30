type Props = { coupon: number; booking?: string; note?: string; buyer?: string; checked: boolean; locked?: boolean; onChange: () => void; onOpen: (reference: string) => void };

// One coupon in a book. A coupon that already has its QR ticket cannot be ticked, and opens that ticket instead.
export default function CouponTick({ coupon, booking, note, buyer, checked, locked, onChange, onOpen }: Props) {
  const name = buyer && <span className="coupon-buyer">{buyer}</span>;
  if (booking) return <button type="button" className="coupon-issued" aria-label={`Coupon ${coupon} has a QR ticket. Open it.`} onClick={() => onOpen(booking)}>✓ {coupon}<small>QR</small>{name}</button>;
  return <label><input type="checkbox" checked={checked} disabled={locked} onChange={onChange} />{coupon}{note && <small>{note}</small>}{name}</label>;
}
