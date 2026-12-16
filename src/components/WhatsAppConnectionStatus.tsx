import type { WhatsAppStatus } from '../types.ts';

const labels: Record<WhatsAppStatus['status'], string> = {
  disconnected: 'Sin conectar',
  pending: 'Pendiente de completar',
  connected: 'Conectado',
  expiring: 'Autorización por vencer',
  expired: 'Autorización vencida',
  reauthorize: 'Requiere reconexión',
};

export const whatsAppWarnings: Partial<Record<WhatsAppStatus['status'], string>> = {
  expiring: 'La autorización de WhatsApp vence en los próximos 14 días.',
  expired: 'La autorización de WhatsApp venció.',
  reauthorize: 'WhatsApp necesita una nueva autorización.',
};

const date = new Intl.DateTimeFormat('es-MX', { dateStyle: 'medium', timeStyle: 'short' });

export function WhatsAppConnectionStatus({ connection }: { connection: WhatsAppStatus }) {
  const { status, displayPhone, expiresAt, lastMessageAt } = connection;
  return <div className="whatsapp-status">
    <div><strong>WhatsApp</strong> <span className={`pill ${whatsAppWarnings[status] ? 'warning' : status === 'connected' ? 'manual' : 'demo'}`}>{labels[status]}</span></div>
    {displayPhone && <div>{displayPhone}</div>}
    {status !== 'disconnected' && <>
      {status === 'expiring' && !connection.subscribed && <div>Suscripción pendiente de completar</div>}
      {status !== 'reauthorize' && (expiresAt ? <div>Vigencia hasta el <time dateTime={new Date(expiresAt).toISOString()}>{date.format(expiresAt)}</time></div> :
        <div>{expiresAt === 0 ? 'Sin caducidad programada' : 'Vigencia pendiente de verificar'}</div>)}
      <div>{lastMessageAt ? <>Último mensaje en el portal el <time dateTime={new Date(lastMessageAt).toISOString()}>{date.format(lastMessageAt)}</time></> :
        'La bandeja aún no tiene mensajes de este número'}</div>
    </>}
  </div>;
}
