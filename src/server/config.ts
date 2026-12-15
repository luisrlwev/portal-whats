import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import type { Business, PortalConfig } from './types.ts';

const root = process.cwd();
const demoPasswords = ['Flores-Piloto-2026!', 'Taller-Piloto-2026!'];

export function loadConfig({ demo = false, env = process.env } = {}): PortalConfig {
  const port = Number(env.PORT || 8787);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT inválido.');
  if (demo) return {
    demo, port, origin: `http://127.0.0.1:${port}`,
    dbPath: join(tmpdir(), 'hpw-portal-whats-demo.sqlite'),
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
  const dbPath = required('PORTAL_DB_PATH');
  const fromDocumentRoot = relative(resolve(root, '..'), dbPath);
  if (!isAbsolute(dbPath) || (!fromDocumentRoot.startsWith(`..${sep}`) && !isAbsolute(fromDocumentRoot))) {
    throw new Error('PORTAL_DB_PATH debe apuntar fuera del directorio público de Apache.');
  }
  const graphVersion = required('META_GRAPH_VERSION');
  const appSecret = required('META_APP_SECRET');
  const verifyToken = required('META_VERIFY_TOKEN');
  if (!/^v\d+\.\d+$/.test(graphVersion) || verifyToken.length < 24) throw new Error('Revisa META_GRAPH_VERSION y META_VERIFY_TOKEN.');
  const businesses = ['A', 'B'].map((slot): Business => {
    const field = (name: string) => required(`BUSINESS_${slot}_${name}`);
    const business = {
      id: slot.toLowerCase(), name: field('NAME'), email: field('EMAIL').toLowerCase(), password: field('PASSWORD'),
      displayPhone: field('DISPLAY_PHONE'), wabaId: field('WABA_ID'), phoneId: field('PHONE_NUMBER_ID'), token: field('ACCESS_TOKEN'),
    };
    if (business.email.length > 254 || !/^\S+@\S+\.\S+$/.test(business.email) || business.password.length < 16 ||
        business.password.length > 256 || demoPasswords.includes(business.password) ||
        !/^\d+$/.test(business.wabaId) || !/^\d+$/.test(business.phoneId) || !/^\+[\d ()-]+$/.test(business.displayPhone)) {
      throw new Error(`Revisa correo, contraseña, número e identificadores del negocio ${slot}.`);
    }
    return business;
  });
  for (const key of ['email', 'phoneId', 'password'] as const) {
    if (businesses[0][key] === businesses[1][key]) throw new Error(`Los negocios deben tener valores distintos para ${key}.`);
  }
  if (businesses[0].displayPhone.replace(/\D/g, '') === businesses[1].displayPhone.replace(/\D/g, '')) {
    throw new Error('Los negocios deben tener números distintos.');
  }
  return { demo, port, origin, dbPath, graphVersion, appSecret, verifyToken, businesses };
}
