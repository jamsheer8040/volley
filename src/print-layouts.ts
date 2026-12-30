// How tickets are arranged on one A4 page. "wide" turns the paper on its side.
export const printLayouts = {
  1: { title: '1 on a page', columns: 1, rows: 1, wide: false },
  2: { title: '2 side by side', columns: 2, rows: 1, wide: true },
  4: { title: '4 on a page', columns: 2, rows: 2, wide: false },
  8: { title: '8 on a page', columns: 4, rows: 2, wide: true },
} as const;
export type PerPage = keyof typeof printLayouts;
export const isPerPage = (value: number): value is PerPage => value in printLayouts;
