import type { InboxPage, ReplyInput, ReplyResult, ThreadPage } from '../types.ts';
import { request } from './api.ts';

export interface InboxSource {
  page: (pending: boolean, before: string | null, signal?: AbortSignal) => Promise<InboxPage>;
  thread: (id: string, before?: string, signal?: AbortSignal) => Promise<ThreadPage>;
  reply: (id: string, input: ReplyInput) => Promise<ReplyResult>;
  simulate: (id: string, body: string) => Promise<unknown>;
}

export function inboxApi(scope: string): InboxSource {
  const conversations = `${scope}/conversations`;
  return {
    page(pending, before, signal) {
      const query = new URLSearchParams({ pending: pending ? '1' : '0' });
      if (before) query.set('before', before);
      return request<InboxPage>(`${conversations}?${query}`, 'GET', undefined, signal);
    },
    thread(id, before, signal) {
      const suffix = before ? `?before=${encodeURIComponent(before)}` : '';
      return request<ThreadPage>(`${conversations}/${id}${suffix}`, 'GET', undefined, signal);
    },
    reply: (id, input) => request<ReplyResult>(`${conversations}/${id}/messages`, 'POST', input),
    simulate: (id, body) => request(`${conversations}/${id}/simulate`, 'POST', { body }),
  };
}
