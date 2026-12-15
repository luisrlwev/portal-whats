export const faqAttachmentMaxBytes = 4 * 1024 * 1024;
export const faqAttachmentAccept = '.pdf,.jpg,.jpeg,.png,.webp';
export const faqAttachmentId = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;

export function faqAttachmentPath(id: string) {
  return `/api/faq-files/${id}`;
}
