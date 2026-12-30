export const ticketCategories = ['Gallery', 'Chair', 'VIP'] as const;
export type Category = typeof ticketCategories[number];
export type OfferAvailability = {
  pricePaise: number | null;
  remaining: number;
  status: 'Available' | 'Sold Out' | 'Sales Closed';
};
export type CategoryAvailability = Record<Category, OfferAvailability>;
export type DayInventory = {
  category: Category;
  capacity: number;
  printedReserved: number;
  heldQuantity?: number | string;
  // Not set while the event sells season tickets only.
  pricePaise: number | null;
  salesOpen: boolean;
};
export type SeasonProduct = { category: Category; pricePaise: number; salesOpen: boolean };

export function isCategory(value: unknown): value is Category {
  return typeof value === 'string' && ticketCategories.some((category) => category === value);
}

export function isUnsignedInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 4_294_967_295;
}

export function offerAvailability(pricePaise: number | null, salesOpen: boolean, remaining: number): OfferAvailability {
  if (!salesOpen) return { pricePaise, remaining: 0, status: 'Sales Closed' };
  return { pricePaise, remaining, status: remaining > 0 ? 'Available' : 'Sold Out' };
}

function remainingCapacity(item: DayInventory) {
  return Math.max(0, item.capacity - item.printedReserved - Number(item.heldQuantity ?? 0));
}

function byCategory(calculate: (category: Category) => OfferAvailability): CategoryAvailability {
  return {
    Gallery: calculate('Gallery'),
    Chair: calculate('Chair'),
    VIP: calculate('VIP'),
  };
}

export function dailyAvailability(inventory: readonly DayInventory[]): CategoryAvailability {
  return byCategory((category) => {
    const item = inventory.find((row) => row.category === category);
    return offerAvailability(item?.pricePaise ?? null, item?.salesOpen ?? false,
      item ? remainingCapacity(item) : 0);
  });
}

export function seasonAvailability(
  products: readonly SeasonProduct[],
  eligibleDays: readonly (readonly DayInventory[])[],
): CategoryAvailability {
  return byCategory((category) => {
    const product = products.find((row) => row.category === category);
    const allocations = eligibleDays.map((rows) => rows.find((row) => row.category === category));
    if (!product?.salesOpen || !allocations.length || !allocations.every((item) => item !== undefined)) {
      return offerAvailability(product?.pricePaise ?? null, false, 0);
    }
    const remaining = allocations.reduce((lowest, item) => Math.min(lowest, remainingCapacity(item)), Infinity);
    return offerAvailability(product.pricePaise, true, remaining);
  });
}
