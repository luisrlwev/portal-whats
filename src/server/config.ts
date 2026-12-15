import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import type { Business, DatabaseConfig, PortalConfig } from './types.ts';

const root = process.cwd();
const demoPasswords = ['Flores-Piloto-2026!', 'Taller-Piloto-2026!'];

export function loadConfig({ demo = false, env = process.env } = {}): PortalConfig {
  const port = Number(env.PORT || 8787);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT inválido.');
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
    if (!value) throw new Error(`Falta ${key}.`);
    return value;
  }

  const origin = required('PORTAL_ORIGIN');
  if (!origin.startsWith('https://') || new URL(origin).origin !== origin) {
    throw new Error('PORTAL_ORIGIN debe ser un origen HTTPS, sin ruta ni barra final.');
  }
  const dbUrl = env.DATABASE_URL_POOLED?.trim() || env.DATABASE_URL?.trim() || env.POSTGRES_URL?.trim();
  let database: DatabaseConfig;
  if (dbUrl) {
    if (!/^postgres(?:ql)?:\/\//.test(dbUrl)) throw new Error('La conexión debe usar una URL de PostgreSQL.');
    const url = new URL(dbUrl);
    if (env.VERCEL === '1') {
      const mode = url.searchParams.get('sslmode');
      if (mode && !['require', 'verify-ca', 'verify-full'].includes(mode)) throw new Error('La conexión de Vercel a PostgreSQL requiere TLS.');
      url.searchParams.set('sslmode', 'verify-full');
    }
    database = { kind: 'postgres', url: url.toString() };
  } else {
    if (env.VERCEL === '1') throw new Error('Falta una URL de PostgreSQL (DATABASE_URL).');
    const dbPath = required('PORTAL_DB_PATH');
    const fromDocumentRoot = relative(resolve(root, '..'), dbPath);
    if (!isAbsolute(dbPath) || (!fromDocumentRoot.startsWith(`..${sep}`) && !isAbsolute(fromDocumentRoot))) {
      throw new Error('PORTAL_DB_PATH debe apuntar fuera del directorio público de Apache.');
    }
    database = { kind: 'sqlite', path: dbPath };
  }

  const businesses = ['A', 'B'].map((slot): Business => {
    const field = (name: string) => required(`BUSINESS_${slot}_${name}`);
    const optional = (name: string) => env[`BUSINESS_${slot}_${name}`]?.trim() || '';
    const wabaId = optional('WABA_ID');
    const phoneId = optional('PHONE_NUMBER_ID');
    const token = optional('ACCESS_TOKEN');
    const business = {
      id: slot.toLowerCase(), name: field('NAME'), email: field('EMAIL').toLowerCase(), password: field('PASSWORD'),
      displayPhone: optional('DISPLAY_PHONE'), wabaId, phoneId, token: token || undefined,
    };
    if (business.email.length > 254 || !/^\S+@\S+\.\S+$/.test(business.email) || business.password.length < 16 ||
        business.password.length > 256 || demoPasswords.includes(business.password) ||
        (business.displayPhone && !/^\+[\d ()-]+$/.test(business.displayPhone))) {
      throw new Error(`Revisa correo, contraseña o número visible del negocio ${slot}.`);
    }
    if ((wabaId || phoneId || token) && (!/^\d+$/.test(wabaId) || !/^\d+$/.test(phoneId) || !token || !business.displayPhone)) {
      throw new Error(`Completa el número visible, los identificadores de Meta y el token del negocio ${slot}.`);
    }
    return business;
  });
  for (const key of ['email', 'phoneId', 'password'] as const) {
    if (businesses[0][key] && businesses[0][key] === businesses[1][key]) throw new Error(`Los negocios deben tener valores distintos para ${key}.`);
  }
  if (businesses[0].displayPhone && businesses[0].displayPhone.replace(/\D/g, '') === businesses[1].displayPhone.replace(/\D/g, '')) {
    throw new Error('Los negocios deben tener números distintos.');
  }
  const meta = businesses.some(business => business.token) ? {
    graphVersion: required('META_GRAPH_VERSION'), appSecret: required('META_APP_SECRET'), verifyToken: required('META_VERIFY_TOKEN'),
  } : undefined;
  if (meta && (!/^v\d+\.\d+$/.test(meta.graphVersion) || meta.verifyToken.length < 24)) throw new Error('Revisa META_GRAPH_VERSION y META_VERIFY_TOKEN.');
  return { demo: false, port, origin, database, meta, businesses };
}
