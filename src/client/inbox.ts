import type { ConversationWork, ConversationWorkInput, InboxFilters, InboxPage, InboxTeam, ReplyInput, ReplyResult, ThreadPage } from '../types.ts';
import { request } from './api.ts';

export interface InboxSource {
  page: (filters: InboxFilters, before: string | null, signal?: AbortSignal) => Promise<InboxPage>;
  thread: (id: string, before?: string, signal?: AbortSignal) => Promise<ThreadPage>;
  reply: (id: string, input: ReplyInput) => Promise<ReplyResult>;
  simulate: (id: string, body: string) => Promise<unknown>;
  team?: (signal?: AbortSignal) => Promise<InboxTeam>;
  updateWork?: (id: string, input: ConversationWorkInput) => Promise<ConversationWork>;
}

export function inboxApi(scope: string): InboxSource {
  const conversations = `${scope}/conversations`;
  return {
    page({ pending, search, status, assignment }, before, signal) {
      const query = new URLSearchParams({ pending: pending ? '1' : '0' });
      if (before) query.set('before', before);
      if (search) query.set('q', search);
      if (status) query.set('status', status);
      if (assignment) query.set('assignment', assignment);
      return request<InboxPage>(`${conversations}?${query}`, 'GET', undefined, signal);
    },
    thread(id, before, signal) {
      const suffix = before ? `?before=${encodeURIComponent(before)}` : '';
      return request<ThreadPage>(`${conversations}/${id}${suffix}`, 'GET', undefined, signal);
    },
    reply: (id, input) => request<ReplyResult>(`${conversations}/${id}/messages`, 'POST', input),
    simulate: (id, body) => request(`${conversations}/${id}/simulate`, 'POST', { body }),
    ...(!scope && {
      team: (signal?: AbortSignal) => request<InboxTeam>(`${conversations}/team`, 'GET', undefined, signal),
      updateWork: (id: string, input: ConversationWorkInput) => request<ConversationWork>(`${conversations}/${id}/work`, 'PUT', input),
    }),
  };
}
