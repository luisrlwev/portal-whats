import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';
import { request } from '../client/api.ts';
import { portalOnboardingHash } from '../site.ts';
import type { OnboardingProgress } from '../types.ts';

export type OnboardingTarget = 'knowledge' | 'agenda' | 'preview';
type Action = 'later' | 'disable-bookings' | 'start-test' | 'finish';

function Step({ title, complete, children }: { title: string; complete: boolean; children: ReactNode }) {
  return <li className="onboarding-step">
    <div className="onboarding-step-heading">
      <h2>{title}</h2>
      <span className={complete ? 'onboarding-done' : 'onboarding-pending'}>{complete ? 'Completado' : 'Pendiente'}</span>
    </div>
    {children}
  </li>;
}

export function Onboarding({ onOpen, onExit, onAgendaVisibility, report, clearError }: {
  onOpen: (target: OnboardingTarget) => void;
  onExit: () => void;
  onAgendaVisibility: (visible: boolean) => void;
  report: (error: unknown) => void;
  clearError: () => void;
}) {
  const [progress, setProgress] = useState<OnboardingProgress | null>(null);
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    request<OnboardingProgress>('/onboarding', 'GET', undefined, controller.signal).then(setProgress)
      .catch(error => { if (!controller.signal.aborted) report(error); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [report, revision]);

  const agendaVisible = progress?.agendaVisible;
  useEffect(() => {
    if (agendaVisible !== undefined) onAgendaVisibility(agendaVisible);
  }, [agendaVisible, onAgendaVisibility]);

  async function update(action: Action) {
    setSaving(true);
    clearError();
    try {
      setProgress(await request<OnboardingProgress>('/onboarding', 'POST', { action }));
      if (action === 'later') onExit();
    } catch (error) { report(error); }
    finally { setSaving(false); }
  }

  function refresh() {
    clearError();
    setRevision(value => value + 1);
  }

  if (!progress) return loading ? <p role="status">Consultando tu progreso…</p> :
    <button className="secondary" type="button" onClick={refresh}>Volver a cargar</button>;

  const { reservations, test } = progress;
  const bookingTest = reservations === true;
  const showAssistantStep = reservations === null || bookingTest || progress.assistantEnabled;
  const verified = Boolean(progress.whatsappConnected && test?.replyDelivered && (!bookingTest || test.bookingConfirmed));
  const steps = [progress.knowledge, reservations !== null, ...(showAssistantStep ? [progress.preview] : []), verified];
  const count = steps.filter(Boolean).length;
  const ready = progress.knowledge && reservations !== null && (!showAssistantStep || progress.preview) &&
    (!bookingTest || progress.assistantEnabled) && progress.whatsappConnected;
  const busy = loading || saving;

  return <div className="onboarding">
    <div className="onboarding-summary">
      <p role="status"><strong>{progress.completed ? 'Recorrido completado' : `${count} de ${steps.length} pasos completados`}</strong></p>
      <progress max={steps.length} value={progress.completed ? steps.length : count} aria-label="Progreso de la configuración inicial" />
      <p>Tu avance se guarda en el portal de tu negocio. Puedes regresar desde el menú <strong>Configuración inicial</strong>.</p>
    </div>

    <ol className="onboarding-steps">
      <Step title="Completa la información de tu negocio" complete={progress.knowledge}>
        <p>Revisa tu nombre y guarda tus servicios o al menos una pregunta frecuente. Puedes agregar la dirección, las políticas y el tono con el que quieres responder.</p>
        <button className="secondary" type="button" onClick={() => onOpen('knowledge')}>Abrir base de conocimiento</button>
      </Step>
      <Step title="¿Quieres permitir reservas por WhatsApp?" complete={reservations !== null}>
        <p>{bookingTest ? 'Las reservas están activas. Puedes ajustar los horarios o pausarlas cuando quieras.' :
          reservations === false ? 'Las reservas están desactivadas. Tu negocio puede atender mensajes por WhatsApp.' :
          'Si eliges que sí, podrás configurar los días, horarios y duración de tus citas.'}</p>
        <div className="onboarding-actions">
          <button className={bookingTest ? 'secondary' : 'primary'} type="button" disabled={busy} onClick={() => onOpen('agenda')}>
            {bookingTest ? 'Configurar disponibilidad' : reservations === false ? 'Activar reservas' : 'Sí, configurar reservas'}
          </button>
          {reservations !== false && <button className="secondary" type="button" disabled={busy} onClick={() => void update('disable-bookings')}>
            {bookingTest ? 'Desactivar reservas' : 'No, solo mensajes'}
          </button>}
        </div>
      </Step>
      {showAssistantStep && <Step title="Prueba tu asistente" complete={progress.preview}>
        <p>Haz una pregunta que pueda responder con tu guía, como el horario o los servicios. El paso se registra al recibir una respuesta. Si cambias la guía, vuelve a probarla.</p>
        {!progress.assistantAvailable && <p>La agencia todavía tiene que habilitar la IA para este portal.</p>}
        <button className="secondary" type="button" onClick={() => onOpen('preview')}>Abrir chat de prueba</button>
      </Step>}
      <Step title="Conecta y comprueba WhatsApp" complete={progress.completed || verified}>
        <p>{reservations === false ? 'Autoriza tu número de WhatsApp Business. Luego comprueba desde otro celular que puedes recibir un mensaje y enviar una respuesta.' :
          'Autoriza tu número de WhatsApp Business. Luego comprueba el recorrido desde otro celular.'}</p>
        {progress.whatsappConnected ? <p className="onboarding-done">Número conectado</p> :
          !progress.whatsappAvailable && <p>La agencia todavía tiene que habilitar la conexión con Meta.</p>}
        {progress.whatsappAvailable && <a className="text-link" href={`/conectar-whatsapp${portalOnboardingHash}`}>
          {progress.whatsappConnected ? 'Ver conexión de WhatsApp' : 'Conectar WhatsApp'}
        </a>}
        {progress.whatsappConnected && bookingTest && !progress.assistantEnabled && <p>Activa las respuestas automáticas en <button className="onboarding-inline" type="button" onClick={() => onOpen('preview')}>Asistente de IA</button>.</p>}
        {progress.whatsappConnected && !progress.completed && !test && <>
          {!ready && <p>Completa los pasos anteriores para habilitar la prueba.</p>}
          <button className="secondary" type="button" disabled={busy || !ready} onClick={() => void update('start-test')}>Preparar prueba de WhatsApp</button>
        </>}
        {test && !progress.completed && <div className="onboarding-test">
          <label>Copia este mensaje y envíalo tal cual desde otro número
            <textarea readOnly rows={2} value={test.message} onFocus={event => event.currentTarget.select()} />
          </label>
          {bookingTest
            ? <p>Cuando el asistente ofrezca horarios, responde con el número de una opción disponible. La cita de prueba ocupa un horario real y puedes cancelarla después en Agenda.</p>
            : <p>Abre el chat en Conversaciones y responde al mensaje de prueba. También puedes usar la respuesta automática si tienes la IA activada.</p>}
          <ul>
            <li>{test.received ? 'Mensaje recibido en la bandeja' : 'Esperando el mensaje de prueba'}</li>
            <li>{test.replyDelivered ? 'Respuesta entregada' : 'Esperando la entrega de la respuesta'}</li>
            {bookingTest && <li>{test.bookingConfirmed ? 'Cita creada y confirmación entregada' : 'Esperando la cita y la entrega de su confirmación'}</li>}
          </ul>
          <button className="secondary" type="button" disabled={busy} onClick={refresh}>{loading ? 'Comprobando…' : 'Comprobar prueba'}</button>
        </div>}
      </Step>
    </ol>

    <div className="onboarding-actions">
      {!progress.completed && ready && verified && <button className="primary" type="button" disabled={busy} onClick={() => void update('finish')}>Finalizar configuración</button>}
      <button className="secondary" type="button" disabled={busy}
        onClick={progress.completed ? onExit : () => void update('later')}>{progress.completed ? 'Ir a conversaciones' : 'Continuar después'}</button>
    </div>
  </div>;
}
