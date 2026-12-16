import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { AccountError } from './accounts.ts';
import { objectFields } from './types.ts';
import type { MetaConfig } from './types.ts';

export const isMetaId = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 30 && !/\D/.test(value);

export interface WhatsAppAsset { wabaId: string; phoneId: string }
export interface TokenHealth { valid: boolean; expiresAt: number | null }
interface ConnectionIdentity extends WhatsAppAsset { businessId: string }

const tokenContext = ({ businessId, wabaId, phoneId }: ConnectionIdentity) => JSON.stringify([businessId, wabaId, phoneId]);

export function encryptToken(token: string, key: Buffer, connection: ConnectionIdentity) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(tokenContext(connection)));
  const encrypted = Buffer.concat([cipher.update(token, 'utf8'), cipher.final()]);
  return [iv, cipher.getAuthTag(), encrypted].map(value => value.toString('base64url')).join('.');
}

export function decryptToken(value: string, key: Buffer, connection: ConnectionIdentity) {
  const [iv, tag, encrypted] = value.split('.').map(part => Buffer.from(part, 'base64url'));
  const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
  decipher.setAAD(Buffer.from(tokenContext(connection)));
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(encrypted), decipher.final()]).toString('utf8');
}

export function createMetaClient(meta: MetaConfig & { signup: NonNullable<MetaConfig['signup']> }, fetcher: typeof fetch = fetch) {
  async function graph(path: string, options: { token?: string; post?: boolean; appToken?: boolean; params?: Record<string, string> } = {}) {
    const url = new URL(`https://graph.facebook.com/${meta.graphVersion}/${path}`);
    for (const [key, value] of Object.entries(options.params ?? {})) url.searchParams.set(key, value);
    const headers = options.token ? { authorization: `Bearer ${options.token}` } : undefined;
    if (options.token && !options.appToken) url.searchParams.set('appsecret_proof', createHmac('sha256', meta.appSecret).update(options.token).digest('hex'));
    let payload: Record<string, unknown>;
    try {
      const response = await fetcher(url, { headers, method: options.post ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(7000) });
      payload = objectFields(await response.json());
      if (response.ok && !payload.error) return payload;
    } catch {
      throw new AccountError(502, 'Por el momento, el portal no pudo comunicarse con Meta. Inténtalo de nuevo.');
    }
    const { code } = objectFields(payload.error);
    // Report only the provider's numeric code. Requests and responses can contain credentials.
    const suffix = typeof code === 'number' && Number.isInteger(code) ? ` Código de Meta ${code}.` : '';
    throw new AccountError(502, `Meta rechazó un paso de la conexión.${suffix}`);
  }

  return {
    async tokenHealth(token: string): Promise<TokenHealth> {
      const payload = await graph('debug_token', {
        token: `${meta.signup.appId}|${meta.appSecret}`,
        appToken: true,
        params: { input_token: token },
      });
      const data = objectFields(payload.data);
      if (typeof data.is_valid !== 'boolean') throw new AccountError(502, 'Meta no pudo confirmar la vigencia de la autorización.');
      const times = [data.expires_at, data.data_access_expires_at].filter((value): value is number =>
        typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= 8_640_000_000_000);
      const expiresAt = times.length ? Math.min(...times) * 1_000 : data.expires_at === 0 ? 0 : null;
      return { valid: data.is_valid && data.app_id === meta.signup.appId, expiresAt };
    },
    async authorize(code: string, asset: WhatsAppAsset) {
      const { access_token: token } = await graph('oauth/access_token', { params: { client_id: meta.signup.appId, client_secret: meta.appSecret, code } });
      if (typeof token !== 'string' || !/^[A-Za-z0-9._~-]{10,4096}$/.test(token)) throw new AccountError(502, 'Meta no entregó una autorización válida.');
      let after: string | undefined;
      let phoneFound = false;
      for (let page = 0; page < 5; page++) {
        const phones = await graph(`${asset.wabaId}/phone_numbers`, { token, params: { fields: 'id', limit: '100', ...(after ? { after } : {}) } });
        if (Array.isArray(phones.data) && phones.data.some(phone => objectFields(phone).id === asset.phoneId)) { phoneFound = true; break; }
        const paging = objectFields(phones.paging);
        const cursor = objectFields(paging.cursors).after;
        if (typeof paging.next !== 'string' || typeof cursor !== 'string' || cursor === after || cursor.length > 1024) break;
        after = cursor;
      }
      if (!phoneFound) throw new AccountError(422, 'El número no pertenece a la cuenta de WhatsApp autorizada en Meta.');
      const phone = await graph(asset.phoneId, { token, params: { fields: 'id,display_phone_number,is_on_biz_app,platform_type' } });
      if (phone.id !== asset.phoneId || phone.is_on_biz_app !== true || phone.platform_type !== 'CLOUD_API') {
        throw new AccountError(422, 'Meta aún no confirma que el número siga activo en WhatsApp Business y en la API.');
      }
      const displayPhone = typeof phone.display_phone_number === 'string' ? phone.display_phone_number.trim() : '';
      if (!/^\+?[0-9 ()-]{7,40}$/.test(displayPhone)) throw new AccountError(502, 'Meta no devolvió el número de teléfono del negocio.');
      return { token, displayPhone };
    },
    async subscribe(wabaId: string, token: string) {
      const response = await graph(`${wabaId}/subscribed_apps`, { token, post: true });
      if (response.success !== true) throw new AccountError(502, 'Meta no confirmó la suscripción a mensajes.');
    },
  };
}
