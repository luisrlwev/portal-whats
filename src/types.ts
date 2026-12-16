export const knowledgeFields = ['services', 'terms', 'quoting', 'tone', 'humanSupport'] as const;
export const knowledgeBusinessNameLimit = 180;
export type KnowledgeField = typeof knowledgeFields[number];

export interface FaqAttachment { id: string; name: string }
export interface Faq { question: string; answer: string; attachment?: FaqAttachment }
export type KnowledgeContent = Record<KnowledgeField, string> & { businessName: string; faqs: Faq[] };
export interface Knowledge { content: KnowledgeContent; version: number }

export type BusinessRole = 'owner' | 'collaborator';
export interface WhatsAppStatus {
  status: 'disconnected' | 'pending' | 'connected' | 'expiring' | 'expired' | 'reauthorize';
  displayPhone: string;
  subscribed: boolean;
  expiresAt: number | null;
  lastMessageAt: number | null;
}
export interface Session {
  name: string; email: string; displayPhone: string; demo: boolean; connected: boolean; businessRole: BusinessRole;
  assistantEnabled?: boolean;
  whatsappStatus?: WhatsAppStatus['status'];
}
export interface AdminSession { role: 'superadmin'; email: string }
export type PortalSession = Session | AdminSession;
export interface AdminMember { id: string; email: string; active: boolean; suspended: boolean; businessRole: BusinessRole }
export interface AdminBusiness { id: string; name: string; suspended: boolean; members: AdminMember[]; whatsapp?: WhatsAppStatus }
export interface Invitation { url: string; expiresAt: number }
export interface SupportAccess extends Omit<Session, 'businessRole'> { id: string; expiresAt: number }
export interface Branding { color: string | null; hasLogo: boolean; version: number }
export interface AssistantSettings { available: boolean; enabled: boolean }
export interface AssistantReply { reply: string; handoff: boolean }
export interface AssistantMessage { direction: 'in' | 'out'; body: string }
export const assistantQuestionLimit = 1500;
export const assistantContextLimit = 8;
export const assistantContextMessageLimit = 800;
export interface AssistantUsageRow {
  businessId: string;
  name: string;
  previewRequests: number;
  automaticRequests: number;
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
  estimatedNanoUsd: number;
  unpricedRequests: number;
}

export interface Contact {
  id: string;
  contact: string;
  contact_name: string;
  contact_phone: string | null;
  contact_username: string | null;
  last_message_at: number;
  human_requested_at: number | null;
}

export interface ConversationSummary extends Contact { preview: string | null }
export interface InboxPage { conversations: ConversationSummary[]; next: string | null; humanPending: number }

export type SendStatus = 'sending' | 'unknown' | 'accepted' | 'sent' | 'delivered' | 'read' | 'failed';
export interface Message {
  id: string;
  direction: 'in' | 'out';
  author: 'human' | 'ai';
  kind: string;
  body: string | null;
  status: SendStatus | 'received';
  occurred_at: number;
}
export interface ThreadPage { conversation: Contact; canReply: boolean; messages: Message[]; next: string | null }
export interface ReplyInput { body: string; requestId: string }
export interface ReplyResult { id: string; status: SendStatus }
