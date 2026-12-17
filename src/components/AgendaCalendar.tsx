import { useEffect, useState } from 'react';
import { shiftAgendaDate } from '../agenda.ts';
import type { AgendaAppointmentTime, AgendaCalendarDay, AgendaCalendarWeek, AgendaTimeRange } from '../agenda.ts';
import { request, wasAborted } from '../client/api.ts';

const civilDate = (value: string) => new Date(`${value}T00:00:00Z`);
const fullDate = new Intl.DateTimeFormat('es-MX', { timeZone: 'UTC', weekday: 'long', day: 'numeric', month: 'long' });
const shortDay = new Intl.DateTimeFormat('es-MX', { timeZone: 'UTC', weekday: 'short' });
const weekRange = new Intl.DateTimeFormat('es-MX', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' });

function dayStatus(day: AgendaCalendarDay, today: string) {
  if (day.status === 'blocked') return 'Bloqueado';
  if (day.status === 'closed') return 'Sin atención';
  if (day.date < today) return 'Día anterior';
  if (!day.available.length) return 'Sin horarios libres';
  return day.available.length === 1 ? '1 horario libre' : `${day.available.length} horarios libres`;
}

function TimeRange({ range: { startsAt, endsAt }, format }: { range: AgendaTimeRange; format: Intl.DateTimeFormat }) {
  return <>
    <time dateTime={new Date(startsAt).toISOString()}>{format.format(startsAt)}</time>
    {'–'}<time dateTime={new Date(endsAt).toISOString()}>{format.format(endsAt)}</time>
  </>;
}

function AppointmentLinks({ appointments, format, onCustomer }: {
  appointments: AgendaAppointmentTime[];
  format: Intl.DateTimeFormat;
  onCustomer: (appointmentId: string) => void;
}) {
  return <ul className="agenda-calendar-hours">
    {appointments.map(appointment => <li key={appointment.id}>
      <button type="button" className="secondary" onClick={() => onCustomer(appointment.id)}>
        <TimeRange range={appointment} format={format} /> <span>Ver ficha</span>
      </button>
    </li>)}
  </ul>;
}

export function AgendaCalendar({ refreshKey, busy, report, onBlock, onCustomer }: {
  refreshKey: number;
  busy: boolean;
  report: (error: unknown) => void;
  onBlock?: (date: string, blocked: boolean) => void;
  onCustomer: (appointmentId: string) => void;
}) {
  const [reference, setReference] = useState<string | null>(null);
  const [selectedDate, setSelectedDate] = useState<string | null>(null);
  const [week, setWeek] = useState<AgendaCalendarWeek | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const controller = new AbortController();
    const query = reference ? `?date=${encodeURIComponent(reference)}` : '';
    setLoading(true);
    request<AgendaCalendarWeek>(`/agenda/calendar${query}`, 'GET', undefined, controller.signal)
      .then(setWeek)
      .catch(error => { if (!wasAborted(error)) report(error); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [refreshKey, reference, report]);

  if (!week) return <p role="status">{loading ? 'Cargando calendario…' : 'No se pudo cargar el calendario.'}</p>;
  const first = week.days[0].date;
  const last = week.days[6].date;
  const day = week.days.find(item => item.date === (selectedDate ?? week.today)) ?? week.days[0];
  const viewingToday = first <= week.today && week.today <= last;
  const format = new Intl.DateTimeFormat('es-MX', { timeZone: week.timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

  function navigate(days: number) {
    const date = shiftAgendaDate(day.date, days);
    setReference(date);
    setSelectedDate(date);
  }

  return <>
    <div className="agenda-calendar-header">
      <div>
        <h3>{weekRange.formatRange(civilDate(first), civilDate(last))}</h3>
        <small className="agenda-calendar-zone">{week.timeZone}</small>
      </div>
      <div className="agenda-calendar-nav" aria-label="Navegación del calendario" role="group">
        <button type="button" className="secondary" disabled={loading} onClick={() => navigate(-7)} aria-label="Semana anterior">‹</button>
        <button type="button" className="secondary" disabled={loading || (viewingToday && day.date === week.today)} onClick={() => {
          setReference(null);
          setSelectedDate(week.today);
        }}>Hoy</button>
        <button type="button" className="secondary" disabled={loading} onClick={() => navigate(7)} aria-label="Semana siguiente">›</button>
      </div>
    </div>
    <div className="agenda-calendar-week" aria-label="Días de la semana" role="group" aria-busy={loading}>
      {week.days.map(item => {
        const status = dayStatus(item, week.today);
        const booked = item.occupied.length === 1 ? '1 cita' : `${item.occupied.length} citas`;
        const cancelled = item.cancelled.length === 1 ? '1 cancelada' : `${item.cancelled.length} canceladas`;
        return <button type="button" className="agenda-calendar-day" key={item.date} disabled={loading}
          aria-pressed={item.date === day.date} aria-current={item.date === week.today ? 'date' : undefined}
          aria-label={[fullDate.format(civilDate(item.date)), status, item.occupied.length && booked, item.cancelled.length && cancelled].filter(Boolean).join(', ')}
          onClick={() => setSelectedDate(item.date)}>
          <span>{shortDay.format(civilDate(item.date))}</span>
          <time dateTime={item.date}>{Number(item.date.slice(-2))}</time>
          <small className={item.status === 'blocked' ? 'agenda-blocked' : undefined}>{status}</small>
          {item.occupied.length > 0 && <small className="agenda-occupied">{booked}</small>}
          {item.cancelled.length > 0 && <small>{cancelled}</small>}
          <span className="agenda-calendar-markers" aria-hidden="true">
            {item.available.length > 0 && <i className="agenda-marker free" />}
            {item.occupied.length > 0 && <i className="agenda-marker occupied" />}
            {item.status === 'blocked' && <i className="agenda-marker blocked" />}
            {item.cancelled.length > 0 && <i className="agenda-marker cancelled" />}
          </span>
        </button>;
      })}
    </div>
    <ul className="agenda-calendar-legend" aria-hidden="true">
      <li><i className="agenda-marker free" /> Libre</li>
      <li><i className="agenda-marker occupied" /> Ocupado</li>
      <li><i className="agenda-marker blocked" /> Bloqueado</li>
      <li><i className="agenda-marker cancelled" /> Cancelado</li>
    </ul>
    <section className="agenda-calendar-detail" aria-labelledby="agenda-calendar-day">
      <header className="agenda-calendar-header">
        <h3 id="agenda-calendar-day">{fullDate.format(civilDate(day.date))}</h3>
        {onBlock && day.date >= week.today && <button type="button" className="secondary" disabled={busy || loading}
          onClick={() => onBlock(day.date, day.status !== 'blocked')}>{day.status === 'blocked' ? 'Quitar bloqueo' : 'Bloquear día'}</button>}
      </header>
      {day.status !== 'open' && <p className={day.status === 'blocked' ? 'agenda-blocked' : undefined}>
        {day.status === 'blocked' ? 'Día bloqueado en la agenda.' : 'Fuera de los días de atención.'}</p>}
      <div className="agenda-calendar-periods">
        {day.status === 'open' && <div>
          <h4>Horarios disponibles</h4>
          {day.available.length ? <ul className="agenda-calendar-hours agenda-free">{day.available.map(range =>
            <li key={range.startsAt}><TimeRange range={range} format={format} /></li>)}</ul> :
            <p>{day.date < week.today ? 'Los horarios de este día ya pasaron.' : 'Ya no quedan horarios libres para este día.'}</p>}
        </div>}
        {(day.status === 'open' || day.occupied.length > 0) && <div>
          <h4>Horarios ocupados</h4>
          {day.occupied.length ? <div className="agenda-occupied"><AppointmentLinks appointments={day.occupied} format={format} onCustomer={onCustomer} /></div> : <p>Sin horarios ocupados.</p>}
        </div>}
        {day.cancelled.length > 0 && <div className="agenda-cancelled">
          <h4>Citas canceladas</h4>
          <AppointmentLinks appointments={day.cancelled} format={format} onCustomer={onCustomer} />
        </div>}
      </div>
    </section>
  </>;
}
