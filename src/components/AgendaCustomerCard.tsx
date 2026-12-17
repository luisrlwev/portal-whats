import { useCallback, useEffect, useRef, useState } from 'react';
import { formatAppointmentDate } from '../agenda.ts';
import type { AgendaCustomer, AgendaCustomerAppointment } from '../agenda.ts';
import { ApiError, errorMessage, request } from '../client/api.ts';

const statusLabel: Record<AgendaCustomerAppointment['status'], string> = {
  scheduled: 'Programada', past: 'Pasada', cancelled: 'Cancelada',
};

export function AgendaCustomerCard({ appointmentId, report }: { appointmentId: string; report: (error: unknown) => void }) {
  const [customer, setCustomer] = useState<AgendaCustomer | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const active = useRef<AbortController | null>(null);

  const load = useCallback(async (before?: string) => {
    active.current?.abort();
    const controller = new AbortController();
    active.current = controller;
    setLoading(true);
    setError('');
    try {
      const query = before ? `?before=${encodeURIComponent(before)}` : '';
      const page = await request<AgendaCustomer>(`/agenda/appointments/${appointmentId}/customer${query}`, 'GET', undefined, controller.signal);
      if (!controller.signal.aborted) setCustomer(current => before && current ? {
        ...page, appointments: [...current.appointments, ...page.appointments],
      } : page);
    } catch (failure) {
      if (controller.signal.aborted) return;
      if (failure instanceof ApiError && failure.status === 401) report(failure);
      else setError(errorMessage(failure));
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, [appointmentId, report]);

  useEffect(() => {
    void load();
    return () => active.current?.abort();
  }, [load]);

  const next = customer?.next;

  return <>
    {error && <p className="error" role="alert">{error}</p>}
    {!customer && (loading ? <p role="status">Cargando ficha…</p> :
      <button type="button" className="secondary" onClick={() => void load()}>Volver a cargar</button>)}
    {customer && <>
      <dl className="agenda-customer-details">
        <div><dt>Nombre</dt><dd>{customer.name || 'Nombre no disponible'}</dd></div>
        <div><dt>WhatsApp</dt><dd>{customer.phone ? `+${customer.phone.replace(/^\+/, '')}` : 'Número no compartido por WhatsApp'}</dd></div>
      </dl>
      <h3>Historial de citas</h3>
      <ul className="agenda-appointments">
        {customer.appointments.map(appointment => <li key={appointment.id}>
          <time dateTime={new Date(appointment.startsAt).toISOString()}>{formatAppointmentDate(appointment)}</time>
          <span className={`agenda-customer-status ${appointment.status}`}>{statusLabel[appointment.status]}</span>
        </li>)}
      </ul>
      {next && <button type="button" className="secondary" disabled={loading}
        onClick={() => void load(next)}>{loading ? 'Cargando…' : 'Ver más citas'}</button>}
    </>}
  </>;
}
