import type { NextApiRequest, NextApiResponse } from 'next';
import { loadConfig } from '../../server/config.ts';
import { createPortal, json } from '../../server/portal.ts';

export const config = { api: { bodyParser: false, externalResolver: true } };

let portal: ReturnType<typeof createPortal> | undefined;

export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  try {
    // Open the database at runtime, so building Next does not require credentials or data.
    portal ??= createPortal(loadConfig({ demo: process.env.PORTAL_DEMO === '1' }));
  } catch (error) {
    console.error('Configuración del portal:', error instanceof Error ? error.message : 'Error desconocido');
    res.setHeader('cache-control', 'no-store');
    return json(res, { error: 'El portal aún no está configurado.' }, 503);
  }
  await portal.handle(req, res);
}
