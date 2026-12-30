import type { Category } from './inventory.ts';

// Every agent coupon is a season ticket. Its price decides the seats.
export const couponTypes: readonly { pricePaise: number; category: Category }[] = [
  { pricePaise: 100_000, category: 'Gallery' },
  { pricePaise: 150_000, category: 'Chair' },
];
export const couponCategory = (pricePaise: number) => couponTypes.find((type) => type.pricePaise === pricePaise)?.category;
