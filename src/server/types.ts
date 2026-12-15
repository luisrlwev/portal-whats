import type { Contact, Message } from '../types.ts';

export interface Business {
  id: string;
  name: string;
  email: string;
  password: string;
  displayPhone: string;
  wabaId: string;
  phoneId: string;
  token?: string;
}

export type PortalConfig = { port: number; origin: string; dbPath: string; businesses: Business[] } & (
  { demo: true } | { demo: false; graphVersion: string; appSecret: string; verifyToken: string }
);

export interface ConversationRow extends Contact {
  business_id: string;
  contact_user_id: string | null;
  last_inbound_at: number;
}

export interface MessageRow extends Message {
  business_id: string;
  conversation_id: string;
  provider_id: string | null;
  request_id: string | null;
}

export function objectFields(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
