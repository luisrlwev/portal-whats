import { knowledgeBusinessNameLimit } from '../types.ts';
import type { Knowledge, KnowledgeContent } from '../types.ts';
import type { Queries } from './database.ts';

export const blankKnowledge = (): KnowledgeContent => ({
  businessName: '', address: '', googleMapsUrl: '', services: '', terms: '', quoting: '', tone: '', humanSupport: '', faqs: [],
});

export async function readKnowledge(query: Queries, businessId: string, accountName = ''): Promise<Knowledge> {
  const row = await query.get<{ content: string; version: number }>('SELECT content, version FROM @knowledge WHERE business_id = ?', businessId);
  if (!row) throw new Error('Falta la guía del negocio.');
  const saved = JSON.parse(row.content) as Partial<KnowledgeContent>;
  return { version: row.version, content: { ...blankKnowledge(), ...saved, businessName: saved.businessName || accountName.slice(0, knowledgeBusinessNameLimit) } };
}

export function isGoogleMapsUrl(value: string) {
  if (!/^https:\/\//i.test(value) || /[\s\\]/.test(value)) return false;
  let url: URL;
  try { url = new URL(value); }
  catch { return false; }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return false;

  const { hostname, pathname } = url;
  if (hostname === 'maps.app.goo.gl') return /^\/[\w-]+\/?$/.test(pathname);
  if (hostname === 'goo.gl') return /^\/maps\/[\w-]+\/?$/.test(pathname);
  if (/^maps\.google\.com(?:\.mx)?$/.test(hostname) && pathname === '/') return Boolean(url.search);
  return /^(?:(?:www|maps)\.)?google\.com(?:\.mx)?$/.test(hostname) && /^\/maps(?:\/|$)/.test(pathname);
}
