import { randomUUID } from 'node:crypto';
import type { FaqAttachment } from '../types.ts';
import { AccountError, businessSuspendedMessage, findBusinessSuspension } from './accounts.ts';
import type { Database } from './database.ts';

export const faqFilesSchema = `
  CREATE TABLE IF NOT EXISTS @faq_files (
    id TEXT PRIMARY KEY, business_id TEXT NOT NULL REFERENCES @businesses(id),
    name TEXT NOT NULL, mime TEXT NOT NULL, data TEXT NOT NULL, expires_at BIGINT
  );
  CREATE INDEX IF NOT EXISTS faq_files_business ON @faq_files(business_id);
  CREATE INDEX IF NOT EXISTS faq_files_expiry ON @faq_files(expires_at);
`;

export function faqFileType(name: string, body: Buffer) {
  const extension = name.split('.').at(-1)?.toLowerCase();
  if (extension === 'pdf' && body.subarray(0, 5).toString('ascii') === '%PDF-') return 'application/pdf';
  if (['jpg', 'jpeg'].includes(extension ?? '') && body.subarray(0, 3).toString('hex') === 'ffd8ff') return 'image/jpeg';
  if (extension === 'png' && body.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return 'image/png';
  if (extension === 'webp' && body.subarray(0, 4).toString('ascii') === 'RIFF' &&
      body.subarray(8, 16).toString('ascii').match(/^WEBPVP8[ LX]$/)) return 'image/webp';
}

export function faqFiles(db: Database) {
  return {
    stage(businessId: string, name: string, mime: string, body: Buffer): Promise<FaqAttachment> {
      const data = body.toString('base64');
      return db.transaction(async tx => {
        if (await findBusinessSuspension(tx, businessId)) throw new AccountError(403, businessSuspendedMessage);
        const now = Date.now();
        await tx.run('DELETE FROM @faq_files WHERE expires_at <= ?', now);
        const count = await tx.get<{ total: number }>('SELECT COUNT(*) AS total FROM @faq_files WHERE business_id = ? AND expires_at IS NOT NULL', businessId);
        if ((count?.total ?? 0) >= 30) throw new AccountError(429, 'Guarda los adjuntos pendientes antes de subir más archivos.');
        const id = randomUUID();
        await tx.run('INSERT INTO @faq_files (id, business_id, name, mime, data, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
          id, businessId, name, mime, data, now + 24 * 60 * 60_000);
        return { id, name };
      });
    },
    shared(id: string, includeBody: boolean) {
      return db.get<{ name: string; mime: string; data?: string }>(`
        SELECT f.name, f.mime${includeBody ? ', f.data' : ''} FROM @faq_files f
        WHERE f.id = ? AND f.expires_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM @suspended_businesses s WHERE s.business_id = f.business_id)`, id);
    },
  };
}
