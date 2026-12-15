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

export type DatabaseConfig = { kind: 'sqlite'; path: string } | { kind: 'postgres'; url: string };
export interface MetaConfig {
  graphVersion: string;
  appSecret: string;
  verifyToken: string;
  signup?: { appId: string; configurationId: string; tokenKey: Buffer };
}
export interface PortalConfig {
  port: number;
  origin: string;
  database: DatabaseConfig;
  businesses: Business[];
  demo: boolean;
  meta?: MetaConfig;
  ai?: { apiKey: string; model: string };
}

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
