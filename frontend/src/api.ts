import type { Diagram, DiagramContent, DiagramSummary } from './types.ts';

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/diagrams${path}`, { ...init, headers: { 'Content-Type': 'application/json' } });
  } catch {
    throw new Error('Cannot reach the server.');
  }
  if (!res.ok) {
    const body = await res.json().catch(() => null);
    throw new Error(body?.error ?? `Request failed (${res.status})`);
  }
  return res.status === 204 ? (undefined as T) : res.json();
}

const at = (id: string) => `/${encodeURIComponent(id)}`;

export const api = {
  list: () => request<DiagramSummary[]>(''),
  get: (id: string) => request<Diagram>(at(id)),
  create: (d: DiagramContent) => request<Diagram>('', { method: 'POST', body: JSON.stringify(d) }),
  update: (id: string, d: DiagramContent) => request<Diagram>(at(id), { method: 'PUT', body: JSON.stringify(d) }),
  remove: (id: string) => request<void>(at(id), { method: 'DELETE' }),
};
