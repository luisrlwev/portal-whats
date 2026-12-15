import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { PortalSetupError } from './startup-error.ts';
import type { Business, DatabaseConfig, PortalConfig } from './types.ts';

const root = process.cwd();
const demoPasswords = ['Flores-Piloto-2026!', 'Taller-Piloto-2026!'];

export function loadConfig({ demo = false, env = process.env } = {}): PortalConfig {
  const port = Number(env.PORT || 8787);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new PortalSetupError('PORT debe ser un puerto numérico válido.');
  if (demo && env.VERCEL !== '1') return {
    demo, port, origin: `http://127.0.0.1:${port}`,
    database: { kind: 'sqlite', path: join(tmpdir(), 'hpw-portal-whats-demo.sqlite') },
    businesses: [
      { id: 'a', name: 'Flor de Marea', email: 'flores@piloto.example', password: demoPasswords[0], displayPhone: '+1 202 555 0101', wabaId: '101', phoneId: '201' },
      { id: 'b', name: 'Taller Horizonte', email: 'taller@piloto.example', password: demoPasswords[1], displayPhone: '+1 202 555 0102', wabaId: '102', phoneId: '202' },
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

  const slots = ['A', 'B'].filter(slot => ['NAME', 'EMAIL', 'PASSWORD', 'DISPLAY_PHONE', 'WABA_ID', 'PHONE_NUMBER_ID', 'ACCESS_TOKEN']
    .some(key => env[`BUSINESS_${slot}_${key}`]?.trim()));
  const businesses = slots.map((slot): Business => {
    const field = (name: string) => required(`BUSINESS_${slot}_${name}`);
    const optional = (name: string) => env[`BUSINESS_${slot}_${name}`]?.trim() || '';
    const wabaId = optional('WABA_ID');
    const phoneId = optional('PHONE_NUMBER_ID');
    const token = optional('ACCESS_TOKEN');
    const business = {
      id: slot.toLowerCase(), name: field('NAME'), email: field('EMAIL').toLowerCase(), password: field('PASSWORD'),
      displayPhone: optional('DISPLAY_PHONE'), wabaId, phoneId, token: token || undefined,
    };
    if (business.email.length > 254 || !/^\S+@\S+\.\S+$/.test(business.email)) {
      throw new PortalSetupError(`BUSINESS_${slot}_EMAIL debe ser un correo válido.`);
    }
    if (business.password.length < 16 || business.password.length > 256) {
      throw new PortalSetupError(`BUSINESS_${slot}_PASSWORD debe tener entre 16 y 256 caracteres.`);
    }
    if (demoPasswords.includes(business.password)) {
      throw new PortalSetupError(`BUSINESS_${slot}_PASSWORD necesita una contraseña propia de producción.`);
    }
    if (business.displayPhone && !/^\+[\d ()-]+$/.test(business.displayPhone)) {
      throw new PortalSetupError(`BUSINESS_${slot}_DISPLAY_PHONE debe tener + y código de país.`);
    }
    if ((wabaId || phoneId || token) && (!/^\d+$/.test(wabaId) || !/^\d+$/.test(phoneId) || !token || !business.displayPhone)) {
      throw new PortalSetupError(`El bloque de WhatsApp BUSINESS_${slot}_* está incompleto. Déjalo vacío hasta conectar ese número.`);
    }
    return business;
  });
  for (const [field, key] of [['email', 'EMAIL'], ['phoneId', 'PHONE_NUMBER_ID'], ['password', 'PASSWORD']] as const) {
    if (businesses.length === 2 && businesses[0][field] && businesses[0][field] === businesses[1][field]) {
      throw new PortalSetupError(`BUSINESS_A_${key} y BUSINESS_B_${key} deben tener valores distintos.`);
    }
  }
  if (businesses.length === 2 && businesses[0].displayPhone && businesses[0].displayPhone.replace(/\D/g, '') === businesses[1].displayPhone.replace(/\D/g, '')) {
    throw new PortalSetupError('BUSINESS_A_DISPLAY_PHONE y BUSINESS_B_DISPLAY_PHONE deben tener números distintos.');
  }
  const meta = businesses.some(business => business.token) ? {
    graphVersion: required('META_GRAPH_VERSION'), appSecret: required('META_APP_SECRET'), verifyToken: required('META_VERIFY_TOKEN'),
  } : undefined;
  if (meta && !/^v\d+\.\d+$/.test(meta.graphVersion)) throw new PortalSetupError('META_GRAPH_VERSION debe tener formato vN.N.');
  if (meta && meta.verifyToken.length < 24) throw new PortalSetupError('META_VERIFY_TOKEN debe tener al menos 24 caracteres.');
  return { demo: false, port, origin, database, meta, businesses };
}
