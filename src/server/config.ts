import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { PortalSetupError } from './startup-error.ts';
import type { DatabaseConfig, MetaConfig, PortalConfig } from './types.ts';
import { demoClinic } from '../agenda.ts';
import { loadAdminMfaKey } from './admin-mfa.ts';
import { readPushKeys } from './attention-push.ts';

const root = process.cwd();

export function loadConfig({ demo = false, env = process.env } = {}): PortalConfig {
  const port = Number(env.PORT || 8787);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new PortalSetupError('PORT debe ser un puerto numérico válido.');
  const apiKey = env.OPENAI_API_KEY?.trim();
  const ai = apiKey ? { apiKey, model: env.OPENAI_MODEL?.trim() || 'gpt-6.1-terra' } : undefined;
  const adminMfaKey = loadAdminMfaKey(env.PORTAL_ADMIN_MFA_KEY);
  if (demo && env.VERCEL !== '1') return {
    demo, port, origin: `http://127.0.0.1:${port}`, ai, adminMfaKey,
    database: { kind: 'sqlite', path: join(tmpdir(), 'hpw-portal-whats-demo.sqlite') },
    businesses: [
      { id: 'a', name: 'Flor de Marea', email: 'flores@piloto.example', password: 'Flores-Piloto-2026!', displayPhone: '+1 202 555 0101', wabaId: '101', phoneId: '201' },
      { id: 'b', name: 'Taller Horizonte', email: 'taller@piloto.example', password: 'Taller-Piloto-2026!', displayPhone: '+1 202 555 0102', wabaId: '102', phoneId: '202' },
      demoClinic,
    ],
  };

  function required(key: string) {
    const value = env[key]?.trim();
    if (!value) throw new PortalSetupError(`Falta ${key}.`);
    return value;
  }

  const origin = required('PORTAL_ORIGIN');
  if (!origin.startsWith('https://') || !URL.canParse(origin) || new URL(origin).origin !== origin) {
    throw new PortalSetupError('PORTAL_ORIGIN debe ser un origen HTTPS, sin ruta ni barra final.');
  }
  const dbKey = (['DATABASE_URL_POOLED', 'DATABASE_URL', 'POSTGRES_URL'] as const).find(key => env[key]?.trim());
  let database: DatabaseConfig;
  if (dbKey) {
    const dbUrl = required(dbKey);
    if (!/^postgres(?:ql)?:\/\//.test(dbUrl) || !URL.canParse(dbUrl)) {
      throw new PortalSetupError(`${dbKey} debe contener una conexión PostgreSQL válida (postgres:// o postgresql://).`);
    }
    const url = new URL(dbUrl);
    if (env.VERCEL === '1') {
      const mode = url.searchParams.get('sslmode');
      if (mode && !['require', 'verify-ca', 'verify-full'].includes(mode)) {
        throw new PortalSetupError(`${dbKey} debe usar TLS. Revisa el parámetro sslmode.`);
      }
      url.searchParams.set('sslmode', 'verify-full');
    }
    database = { kind: 'postgres', url: url.toString() };
  } else {
    if (env.VERCEL === '1') throw new PortalSetupError('Falta DATABASE_URL_POOLED o DATABASE_URL en las variables de Production.');
    const dbPath = required('PORTAL_DB_PATH');
    const fromDocumentRoot = relative(resolve(root, '..'), dbPath);
    if (!isAbsolute(dbPath) || (!fromDocumentRoot.startsWith(`..${sep}`) && !isAbsolute(fromDocumentRoot))) {
      throw new PortalSetupError('PORTAL_DB_PATH debe apuntar fuera del directorio público de Apache.');
    }
    database = { kind: 'sqlite', path: dbPath };
  }

  let meta: MetaConfig | undefined;
  // The signup configuration ID activates the integration once the deployment is ready.
  const configurationId = env.META_WHATSAPP_CONFIG_ID?.trim();
  if (configurationId) {
    const appId = required('META_APP_ID');
    const graphVersion = required('META_GRAPH_VERSION');
    const appSecret = required('META_APP_SECRET');
    const verifyToken = required('META_VERIFY_TOKEN');
    const tokenKey = Buffer.from(required('META_WHATSAPP_TOKEN_KEY'), 'base64');
    if (!/^\d{1,30}$/.test(appId) || !/^\d{1,30}$/.test(configurationId)) throw new PortalSetupError('Revisa los identificadores de la app y de Embedded Signup.');
    if (!/^v\d{1,3}\.\d{1,3}$/.test(graphVersion)) throw new PortalSetupError('Revisa la versión de Graph API.');
    if (verifyToken.length < 24 || tokenKey.length !== 32) throw new PortalSetupError('Revisa el token del webhook y la clave de cifrado de WhatsApp.');
    meta = { graphVersion, appSecret, verifyToken, signup: { appId, configurationId, tokenKey } };
  }
  const cronSecret = env.CRON_SECRET;
  const attentionPush = readPushKeys(env.PUSH_VAPID_PUBLIC_KEY?.trim(), env.PUSH_VAPID_PRIVATE_KEY?.trim(), origin);
  if ((env.PUSH_VAPID_PUBLIC_KEY || env.PUSH_VAPID_PRIVATE_KEY) && !attentionPush) {
    console.error('No se activó Web Push. Revisa la configuración de las claves VAPID.');
  }
  return { demo: false, port, origin, database, businesses: [], meta, ai, adminMfaKey,
    attentionPush,
    cronSecret: cronSecret && /^[\x21-\x7e]{16,512}$/.test(cronSecret) ? cronSecret : undefined };
}
