import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { agendaDays, formatAppointmentDate } from '../agenda.ts';
import type { AgendaReport, AgendaSettings } from '../agenda.ts';
import { request, wasAborted } from '../client/api.ts';
import { AgendaCalendar } from './AgendaCalendar.tsx';
import { AgendaCustomerCard } from './AgendaCustomerCard.tsx';
import { AgendaDigestPanel } from './AgendaDigestPanel.tsx';

function delivery(status: string | null) {
  if (['delivered', 'read'].includes(status ?? '')) return 'Confirmación entregada';
  if (status === 'sent') return 'Confirmación enviada';
  if (status === 'accepted') return 'Confirmación aceptada por WhatsApp';
  if (status === 'failed') return 'Falló el envío de la confirmación';
  return 'Envío sin confirmar';
}

export function Agenda({ owner, initialView = 'calendar', onAgendaVisibility, report, clearError }: {
  owner: boolean; initialView?: 'calendar' | 'settings'; onAgendaVisibility: (visible: boolean) => void;
  report: (error: unknown) => void; clearError: () => void;
}) {
  const [data, setData] = useState<AgendaReport | null>(null);
  const [settings, setSettings] = useState<AgendaSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [date, setDate] = useState('');
  const [cancelling, setCancelling] = useState<string | null>(null);
  const [view, setView] = useState<'calendar' | 'appointments' | 'settings' | 'digest'>(initialView);
  const [refreshKey, setRefreshKey] = useState(0);
  const [customerAppointment, setCustomerAppointment] = useState<string | null>(null);
  const customerDialog = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    request<AgendaReport>('/agenda', 'GET', undefined, controller.signal).then(current => {
      setData(current);
      setSettings({ ...current.settings, enabled: current.settings.enabled || initialView === 'settings' });
    }).catch(error => { if (!wasAborted(error)) report(error); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [initialView, report]);

  const agendaVisible = data?.agendaVisible;
  useEffect(() => {
    if (agendaVisible !== undefined) onAgendaVisibility(agendaVisible);
  }, [agendaVisible, onAgendaVisibility]);

  async function change(path: string, method: 'PUT' | 'POST', input: unknown, message: string) {
    if (busy) return false;
    setBusy(true);
    setNotice('');
    clearError();
    try {
      const next = await request<AgendaReport>(path, method, input);
      setData(next);
      setRefreshKey(key => key + 1);
      if (path.endsWith('/settings')) setSettings(next.settings);
      setNotice(message);
      return true;
    } catch (error) { report(error); return false; }
    finally { setBusy(false); }
  }

  async function refresh() {
    if (busy) return;
    setBusy(true);
    clearError();
    try {
      setData(await request<AgendaReport>('/agenda'));
      setRefreshKey(key => key + 1);
    }
    catch (error) { report(error); }
    finally { setBusy(false); }
  }

  function edit(changes: Partial<AgendaSettings>) {
    setSettings(current => current && { ...current, ...changes });
  }

  async function blockDate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (date && await change('/agenda/closed-date', 'PUT', { date, closed: true }, 'Fecha bloqueada.')) setDate('');
  }

  function openCustomer(appointmentId: string) {
    clearError();
    setCustomerAppointment(appointmentId);
    customerDialog.current?.showModal();
  }

  if (loading) return <p role="status">Cargando agenda…</p>;
  if (!data || !settings) return <p>No se pudo cargar la agenda.</p>;
  return <div className="agenda-layout">
    <div className="usage-toolbar">
      <div className="agenda-views" aria-label="Vista de la agenda" role="group">
        <button type="button" aria-pressed={view === 'calendar'} onClick={() => setView('calendar')}>Calendario</button>
        <button type="button" aria-pressed={view === 'appointments'} onClick={() => setView('appointments')}>Próximas citas</button>
        {owner && <button type="button" aria-pressed={view === 'settings'} onClick={() => setView('settings')}>Disponibilidad</button>}
        {owner && <button type="button" aria-pressed={view === 'digest'} onClick={() => setView('digest')}>Resumen diario</button>}
      </div>
      <button type="button" className="secondary" disabled={busy} onClick={() => void refresh()}>Actualizar</button>
    </div>
    <p className="agenda-booking-status">{data.settings.enabled ? 'Reservas por WhatsApp activas' : 'Reservas por WhatsApp pausadas'}</p>
    {notice && <p role="status">{notice}</p>}
    {view === 'calendar' && <section className="admin-card" aria-label="Calendario semanal">
      <AgendaCalendar refreshKey={refreshKey} busy={busy} report={report} onCustomer={openCustomer} onBlock={owner ? (date, blocked) => {
        void change('/agenda/closed-date', 'PUT', { date, closed: blocked }, blocked ? 'Fecha bloqueada.' : 'Fecha habilitada.');
      } : undefined} />
    </section>}
    {view === 'appointments' && <section className="admin-card" aria-label="Próximas citas">
      {data.appointments.length ? <ul className="agenda-appointments">
        {data.appointments.map(appointment => <li key={appointment.id}>
          <div><strong>{appointment.contactName || appointment.contactPhone || 'Contacto de WhatsApp'}</strong>
            <p><time dateTime={new Date(appointment.startsAt).toISOString()}>{formatAppointmentDate(appointment)}</time>
              {' · '}{Math.round((appointment.endsAt - appointment.startsAt) / 60_000)} min</p>
            <small>{delivery(appointment.confirmation)}</small>
          </div>
          <div className="agenda-actions">
            <button type="button" className="secondary" onClick={() => openCustomer(appointment.id)}>Ver ficha</button>
            {owner && cancelling !== appointment.id && <button type="button" className="secondary" disabled={busy}
              onClick={() => setCancelling(appointment.id)}>Cancelar cita</button>}
          </div>
          {owner && cancelling === appointment.id && <div className="agenda-actions agenda-cancel-confirm">
            <p>La cita liberará el horario. Avisa al cliente desde Conversaciones.</p>
            <button type="button" className="secondary danger" disabled={busy} onClick={async () => {
              if (await change('/agenda/cancel', 'POST', { id: appointment.id }, 'Cita cancelada.')) setCancelling(null);
            }}>Confirmar cancelación</button>
            <button type="button" className="secondary" onClick={() => setCancelling(null)}>Volver</button>
          </div>}
        </li>)}
      </ul> : <p>Aún no hay citas próximas.</p>}
    </section>}
    {view === 'settings' && owner && <section className="admin-card" aria-label="Disponibilidad">
      <form className="agenda-form" onSubmit={event => {
        event.preventDefault();
        void change('/agenda/settings', 'PUT', settings, 'Disponibilidad guardada.');
      }}>
        <label className="agenda-check"><input type="checkbox" checked={settings.enabled} onChange={event => edit({ enabled: event.target.checked })} />
          Permitir reservas por WhatsApp</label>
        <div>
          <label className="agenda-check"><input type="checkbox" checked={settings.includeLocation} aria-describedby="agenda-location-help"
            onChange={event => edit({ includeLocation: event.target.checked })} />
            Incluir la ubicación en la confirmación por WhatsApp</label>
          <p id="agenda-location-help" className="faq-help">Se agregan la dirección y el enlace de Google Maps que guardes en Base de conocimiento.</p>
        </div>
        <label>Zona horaria<input value={settings.timeZone} onChange={event => edit({ timeZone: event.target.value })}
          placeholder="America/Cancun" list="agenda-time-zones" required maxLength={80} /></label>
        <datalist id="agenda-time-zones">
          <option value="America/Cancun" /><option value="America/Mexico_City" /><option value="America/Merida" />
          <option value="America/Monterrey" /><option value="America/Tijuana" />
        </datalist>
        <fieldset className="agenda-days"><legend>Días de atención</legend>
          {agendaDays.map(({ id, label }) => <label key={id} className="agenda-check">
            <input type="checkbox" checked={settings.weekdays.includes(id)} onChange={event => edit({
              weekdays: event.target.checked ? [...settings.weekdays, id] : settings.weekdays.filter(day => day !== id),
            })} />{label}
          </label>)}
        </fieldset>
        <div className="agenda-hours">
          <label>Abre a las<input type="time" value={settings.opens} required onChange={event => edit({ opens: event.target.value })} /></label>
          <label>Cierra a las<input type="time" value={settings.closes} required onChange={event => edit({ closes: event.target.value })} /></label>
          <label>Duración en minutos<input type="number" min="5" max="120" required value={settings.duration || ''}
            onChange={event => edit({ duration: Number(event.target.value) })} /></label>
        </div>
        <div><button className="primary" disabled={busy}>
          {!data.settings.enabled && settings.enabled ? 'Guardar y activar reservas' : 'Guardar disponibilidad'}
        </button></div>
      </form>
      <h3>Fechas bloqueadas</h3>
      <form className="agenda-actions" onSubmit={blockDate}>
        <label>Fecha<input type="date" value={date} required onChange={event => setDate(event.target.value)} /></label>
        <button className="secondary" disabled={busy}>Bloquear día</button>
      </form>
      {data.closedDates.length > 0 && <ul className="agenda-appointments">
        {data.closedDates.map(closed => <li key={closed}>
          <time dateTime={closed}>{closed}</time>
          <button type="button" className="secondary" disabled={busy}
            onClick={() => void change('/agenda/closed-date', 'PUT', { date: closed, closed: false }, 'Fecha habilitada.')}>Quitar bloqueo</button>
        </li>)}
      </ul>}
    </section>}
    {view === 'digest' && owner && <AgendaDigestPanel refreshKey={refreshKey} report={report} clearError={clearError} />}
    <dialog className="agenda-customer-dialog" ref={customerDialog} aria-labelledby="agenda-customer-title"
      onClose={() => setCustomerAppointment(null)}>
      <div className="agenda-customer-body">
        <header className="usage-toolbar">
          <h2 id="agenda-customer-title">Ficha del cliente</h2>
          <button type="button" className="secondary" onClick={() => customerDialog.current?.close()}>Cerrar</button>
        </header>
        {customerAppointment && <AgendaCustomerCard key={customerAppointment} appointmentId={customerAppointment} report={report} />}
      </div>
    </dialog>
  </div>;
}
