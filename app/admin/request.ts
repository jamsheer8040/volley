export class RequestError extends Error {
  constructor(message: string, public status: number) { super(message); }
}

export async function request<T>(url: string, method = 'GET', data?: object): Promise<T> {
  const response = await fetch(url, {
    method, cache: 'no-store',
    ...(data ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(data) } : {}),
  });
  if (response.status === 204) return undefined as T;
  const result = await response.json().catch(() => null);
  if (!response.ok) throw new RequestError(result?.error ?? 'The server could not complete the request. Try again.', response.status);
  return result as T;
}

export const formatDate = (date: string) => new Date(date + 'T00:00:00Z').toLocaleDateString('en-GB', {
  day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC',
});

// Lets a panel share the page's busy state, messages and sign-out handling.
export type PanelProps = { busy: boolean; run: (action: () => Promise<void>) => Promise<void>; setNotice: (text: string) => void };
