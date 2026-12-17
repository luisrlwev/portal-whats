import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import type { AgendaDigestReport, AgendaDigestSettings, AgendaDigestStatus } from '../agenda.ts';
import { request, wasAborted } from '../client/api.ts';

const deliveryLabel: Record<AgendaDigestStatus, string> = {
  sending: 'Enviando', accepted: 'Aceptado por WhatsApp', delivered: 'Entregado',
  failed: 'Falló el envío', unknown: 'Envío sin confirmar', retry: 'Pendiente de reintento',
};

const localDate = new Intl.DateTimeFormat('es-MX', { timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric' });

export function AgendaDigestPanel({ refreshKey, report, clearError }: {
  refreshKey: number;
  report: (error: unknown) => void;
  clearError: () => void;
}) {
  const [data, setData] = useState<AgendaDigestReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    request<AgendaDigestReport>('/agenda/digest', 'GET', undefined, controller.signal).then(setData)
      .catch(error => { if (!wasAborted(error)) report(error); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [refreshKey, report]);

  function edit(changes: Partial<AgendaDigestSettings>) {
    setNotice('');
    setData(current => current && { ...current, settings: { ...current.settings, ...changes } });
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!data || saving || loading) return;
    clearError();
    setNotice('');
    setSaving(true);
    try {
      setData(await request<AgendaDigestReport>('/agenda/digest', 'PUT', data.settings));
      setNotice('Ajustes del resumen guardados.');
    } catch (error) { report(error); }
    finally { setSaving(false); }
  }

  if (!data) return <p role="status">{loading ? 'Cargando resumen diario…' : 'No se pudieron cargar los ajustes del resumen diario.'}</p>;
  const { settings, timeZone, ready, connected, last } = data;
  return <section className="admin-card" aria-labelledby="agenda-digest-title">
    <h2 id="agenda-digest-title">Resumen diario por WhatsApp</h2>
    {!ready && <p className="warning pill">El envío automático está pendiente de configurar en el despliegue.</p>}
    {ready && !connected && <p className="warning pill">Conecta el WhatsApp del negocio para que se pueda enviar el resumen.</p>}
    <form className="agenda-form" onSubmit={save}>
      <label className="agenda-check"><input type="checkbox" checked={settings.enabled}
        onChange={event => edit({ enabled: event.target.checked })} /> Recibir el resumen diario en mi WhatsApp</label>
      <div className="agenda-hours">
        <label>Hora de envío<input type="time" min="00:00" step={900} value={settings.time} required
          aria-describedby="agenda-digest-zone" onChange={event => edit({ time: event.target.value })} /></label>
        <label>Mi número de WhatsApp<input type="tel" value={settings.recipient}
          maxLength={35} required={settings.enabled} placeholder="Ej. +52 998 123 4567"
          onChange={event => edit({ recipient: event.target.value })} /></label>
      </div>
      <p id="agenda-digest-zone" className="agenda-booking-status">Elige la hora local de la agenda ({timeZone}) en intervalos de 15 minutos. El envío puede llegar unos minutos después.</p>
      <div className="agenda-hours">
        <label>Plantilla aprobada en Meta<input value={settings.templateName} maxLength={128} required autoCapitalize="none"
          onChange={event => edit({ templateName: event.target.value.trim() })} /></label>
        <label>Código de idioma<input value={settings.language} maxLength={8} required autoCapitalize="none" placeholder="es_MX"
          onChange={event => edit({ language: event.target.value.trim() })} /></label>
      </div>
      <details>
        <summary>Texto de la plantilla de Meta</summary>
        <p className="agenda-digest-template">{'Resumen de la agenda para el {{1}}. Tienes {{2}} citas programadas.\nHorarios y clientes: {{3}}.\nConsulta {{4}} para ver la agenda completa o desactivar este aviso.'}</p>
      </details>
      <div><button className="primary" type="submit" disabled={saving || loading}>Guardar resumen diario</button></div>
    </form>
    {notice && <p role="status">{notice}</p>}
    {last && <div className="agenda-digest-last">
      <h3>Último intento</h3>
      <p><time dateTime={last.date}>{localDate.format(new Date(`${last.date}T00:00:00Z`))}</time> · {deliveryLabel[last.status]}</p>
      {last.reason && <p>{last.reason}</p>}
    </div>}
  </section>;
}
