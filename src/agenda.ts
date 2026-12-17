export const agendaDays = [
  { id: 1, label: 'Lunes' }, { id: 2, label: 'Martes' }, { id: 3, label: 'Miércoles' },
  { id: 4, label: 'Jueves' }, { id: 5, label: 'Viernes' }, { id: 6, label: 'Sábado' }, { id: 0, label: 'Domingo' },
] as const;

export interface AgendaSettings {
  enabled: boolean;
  includeLocation: boolean;
  timeZone: string;
  weekdays: number[];
  opens: string;
  closes: string;
  duration: number;
}

export const defaultAgenda: AgendaSettings = {
  enabled: false, includeLocation: false, timeZone: 'America/Cancun', weekdays: [1, 2, 3, 4, 5], opens: '09:00', closes: '17:00', duration: 30,
};

export const demoClinic = {
  id: 'c1a1a000-0000-4000-8000-000000000001', name: 'Clínica Dental Demo',
  email: 'clinica@piloto.example', password: 'Clinica-Piloto-2026!', displayPhone: '+1 202 555 0103', wabaId: '103', phoneId: '203',
};

export interface Appointment {
  id: string;
  startsAt: number;
  endsAt: number;
  timeZone: string;
  contactName: string;
  contactPhone: string | null;
  confirmation: string | null;
}

export interface AgendaReport {
  settings: AgendaSettings;
  appointments: Appointment[];
  closedDates: string[];
}

export interface AgendaTimeRange {
  startsAt: number;
  endsAt: number;
}

export interface AgendaCalendarDay {
  date: string;
  status: 'open' | 'blocked' | 'closed';
  available: AgendaTimeRange[];
  occupied: AgendaTimeRange[];
}

export interface AgendaCalendarWeek {
  today: string;
  timeZone: string;
  days: AgendaCalendarDay[];
}

export function shiftAgendaDate(date: string, days: number) {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}
