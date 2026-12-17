import { createHmac } from 'node:crypto';
import { isMetaId } from './meta.ts';
import { objectFields } from './types.ts';
import type { MetaConfig } from './types.ts';

const maxAudioBytes = 16 * 1024 * 1024;
const formats = new Map([
  ['audio/ogg', 'ogg'], ['application/ogg', 'ogg'],
  ['audio/mpeg', 'mp3'], ['audio/mp3', 'mp3'],
  ['audio/mp4', 'm4a'], ['audio/x-m4a', 'm4a'],
  ['audio/wav', 'wav'], ['audio/x-wav', 'wav'],
  ['audio/webm', 'webm'], ['audio/flac', 'flac'],
]);
const mime = (value: string) => value.split(';', 1)[0].trim().toLowerCase();

export async function downloadWhatsAppAudio(meta: MetaConfig, connection: { phoneId: string; token: string },
  mediaId: string, signal: AbortSignal, fetcher: typeof fetch) {
  if (!isMetaId(mediaId) || !isMetaId(connection.phoneId)) throw new Error('Identificador de audio inválido.');
  const metadataUrl = new URL(`https://graph.facebook.com/${meta.graphVersion}/${mediaId}`);
  metadataUrl.searchParams.set('phone_number_id', connection.phoneId);
  if (meta.signup) metadataUrl.searchParams.set('appsecret_proof', createHmac('sha256', meta.appSecret).update(connection.token).digest('hex'));
  const options = { headers: { authorization: `Bearer ${connection.token}` }, signal, redirect: 'error' } as const;
  const response = await fetcher(metadataUrl, options);
  if (!response.ok) throw new Error('Meta no entregó los datos del audio.');
  const media = objectFields(await response.json());
  const type = typeof media.mime_type === 'string' ? mime(media.mime_type) : '';
  const extension = formats.get(type);
  const size = Number(media.file_size);
  if (media.id !== mediaId || !extension || (media.file_size != null && (!Number.isSafeInteger(size) || size <= 0 || size > maxAudioBytes))) {
    throw new Error('El formato o tamaño del audio no es compatible.');
  }
  const url = typeof media.url === 'string' && URL.canParse(media.url) ? new URL(media.url) : null;
  if (url?.origin !== 'https://lookaside.fbsbx.com' || url.username || url.password || url.pathname !== '/whatsapp_business/attachments/') {
    throw new Error('Meta devolvió una ubicación de audio inesperada.');
  }
  const download = await fetcher(url, options);
  const contentType = mime(download.headers.get('content-type') ?? '');
  const contentLength = Number(download.headers.get('content-length'));
  if (!download.ok || !download.body || contentLength > maxAudioBytes ||
      (contentType && contentType !== 'application/octet-stream' && formats.get(contentType) !== extension)) {
    await download.body?.cancel();
    throw new Error('No se pudo descargar el audio de WhatsApp.');
  }
  const reader = download.body.getReader();
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let length = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maxAudioBytes) {
        await reader.cancel();
        throw new Error('El audio supera el tamaño permitido.');
      }
      chunks.push(new Uint8Array(value));
    }
  } finally { reader.releaseLock(); }
  if (!length || (media.file_size != null && length !== size)) throw new Error('Meta devolvió un audio incompleto.');
  return new File(chunks, `audio.${extension}`, { type });
}
