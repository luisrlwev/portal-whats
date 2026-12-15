import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { PortalSetupError } from './startup-error.ts';
import type { DatabaseConfig, PortalConfig } from './types.ts';

const root = process.cwd();

export function loadConfig({ demo = false, env = process.env } = {}): PortalConfig {
  const port = Number(env.PORT || 8787);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new PortalSetupError('PORT debe ser un puerto numérico válido.');
  if (demo && env.VERCEL !== '1') return {
    demo, port, origin: `http://127.0.0.1:${port}`,
    database: { kind: 'sqlite', path: join(tmpdir(), 'hpw-portal-whats-demo.sqlite') },
    businesses: [
      { id: 'a', name: 'Flor de Marea', email: 'flores@piloto.example', password: 'Flores-Piloto-2026!', displayPhone: '+1 202 555 0101', wabaId: '101', phoneId: '201' },
      { id: 'b', name: 'Taller Horizonte', email: 'taller@piloto.example', password: 'Taller-Piloto-2026!', displayPhone: '+1 202 555 0102', wabaId: '102', phoneId: '202' },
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

  return { demo: false, port, origin, database, businesses: [] };
}
