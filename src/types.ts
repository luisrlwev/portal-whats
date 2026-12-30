export const knowledgeFields = ['services', 'terms', 'quoting', 'tone', 'humanSupport'] as const;
export const knowledgeBusinessNameLimit = 180;
export const knowledgeAddressLimit = 500;
export const knowledgeMapsUrlLimit = 2048;
export type KnowledgeField = typeof knowledgeFields[number];

export interface FaqAttachment { id: string; name: string }
export interface Faq { question: string; answer: string; attachment?: FaqAttachment }
export type KnowledgeContent = Record<KnowledgeField, string> & {
  businessName: string;
  address: string;
  googleMapsUrl: string;
  faqs: Faq[];
};
export interface Knowledge { content: KnowledgeContent; version: number }

export type BusinessRole = 'owner' | 'collaborator';
export const accountNameLimit = 120;
export const passwordMinLength = 16;
export const passwordMaxLength = 256;
export interface OwnerProfile { name: string; email: string }
export interface OwnerTwoStep {
  available: boolean;
  enabled: boolean;
  remainingCodes: number;
  recentRecovery: boolean;
}
export interface WhatsAppStatus {
  status: 'disconnected' | 'pending' | 'connected' | 'expiring' | 'expired' | 'reauthorize';
  displayPhone: string;
  subscribed: boolean;
  expiresAt: number | null;
  lastMessageAt: number | null;
}
export interface Session {
  name: string; email: string; displayPhone: string; demo: boolean; connected: boolean; businessRole: BusinessRole;
  agendaVisible?: boolean;
  assistantEnabled?: boolean;
  openOnboarding?: boolean;
  assistantQuota?: AssistantQuotaStatus;
  whatsappStatus?: WhatsAppStatus['status'];
}
export interface OnboardingProgress {
  knowledge: boolean;
  agenda: boolean;
  reservations: boolean | null;
  agendaVisible: boolean;
  preview: boolean;
  assistantAvailable: boolean;
  assistantEnabled: boolean;
  whatsappAvailable: boolean;
  whatsappConnected: boolean;
  test: { message: string; received: boolean; replyDelivered: boolean; bookingConfirmed: boolean } | null;
  completed: boolean;
}

export interface AdminSession { role: 'superadmin'; email: string }
export type PortalSession = Session | AdminSession;
export interface AdminMember { id: string; email: string; active: boolean; suspended: boolean; businessRole: BusinessRole }
export interface AdminBusiness { id: string; name: string; suspended: boolean; members: AdminMember[]; whatsapp?: WhatsAppStatus }
export interface Invitation { url: string; expiresAt: number }
export interface SupportAccess extends Omit<Session, 'businessRole'> { id: string; expiresAt: number }
export interface Branding { color: string | null; hasLogo: boolean; version: number }
export interface AssistantSettings { available: boolean; enabled: boolean }
export interface AssistantReply {
  reply: string; handoff: boolean;
  booking?: { action: 'offer'; date: string | null } | { action: 'team' };
}
export interface AssistantMessage { direction: 'in' | 'out'; body: string }
export const assistantQuestionLimit = 1500;
export const assistantContextLimit = 8;
export const assistantContextMessageLimit = 800;
export interface AssistantUsageRow {
  businessId: string;
  name: string;
  previewRequests: number;
  automaticRequests: number;
  transcriptionRequests: number;
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
  estimatedNanoUsd: number;
  unpricedRequests: number;
}
export type AssistantQuotaStatus = 'available' | 'near' | 'reached' | 'paused';
export interface AssistantQuotaRow {
  businessId: string;
  name: string;
  limit: number;
  used: number;
  status: AssistantQuotaStatus;
}
export interface AssistantQuotaReport { month: string; businesses: AssistantQuotaRow[] }

export interface Contact {
  id: string;
  contact: string;
  contact_name: string;
  contact_phone: string | null;
  contact_username: string | null;
  last_message_at: number;
  human_requested_at: number | null;
}

export const conversationStatuses = ['open', 'in_progress', 'resolved'] as const;
export type ConversationStatus = typeof conversationStatuses[number];
export const conversationStatusLabels: Record<ConversationStatus, string> = {
  open: 'Abierta', in_progress: 'En seguimiento', resolved: 'Resuelta',
};
export const inboxSearchLimit = 100;
export type InboxAssignmentFilter = 'mine' | 'unassigned';
export interface InboxFilters {
  pending: boolean; search: string; status: ConversationStatus | ''; assignment: InboxAssignmentFilter | '';
}
export interface InboxMember { id: string; email: string }
export interface InboxTeam { viewerId: string; owner: boolean; members: InboxMember[] }
export interface ConversationWork {
  status: ConversationStatus; assignee: InboxMember | null; statusChangedAt: number | null; version: number;
  manualControl: boolean;
}
export interface ConversationWorkInput { status: ConversationStatus; assigneeId: string | null; version: number; manualControl?: boolean }
export interface TrackedContact extends Contact { work: ConversationWork }
export interface ConversationSummary extends TrackedContact { preview: string | null }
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
export interface ThreadPage { conversation: TrackedContact; canReply: boolean; messages: Message[]; next: string | null }
export interface ReplyInput { body: string; requestId: string }
export interface ReplyResult { id: string; status: SendStatus }
