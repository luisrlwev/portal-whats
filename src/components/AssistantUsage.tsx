import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { request, wasAborted } from '../client/api.ts';
import type { AssistantQuotaReport, AssistantQuotaRow, AssistantQuotaStatus, AssistantUsageRow } from '../types.ts';

const number = new Intl.NumberFormat('es-MX');
const dollars = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'USD', currencyDisplay: 'code', maximumFractionDigits: 8 });

function Cost({ row }: { row: AssistantUsageRow }) {
  const total = row.previewRequests + row.automaticRequests + row.transcriptionRequests;
  if (total > 0 && row.unpricedRequests === total) return <span>Por estimar</span>;
  return <>{dollars.format(row.estimatedNanoUsd / 1_000_000_000)}
    {row.unpricedRequests > 0 && <small>{number.format(row.unpricedRequests)} por estimar</small>}</>;
}

function counts(row: AssistantUsageRow) {
  return <>
    <td>{number.format(row.previewRequests)}</td><td>{number.format(row.automaticRequests)}</td><td>{number.format(row.transcriptionRequests)}</td>
    <td>{number.format(row.inputTokens)}</td><td>{number.format(row.cachedTokens)}</td><td>{number.format(row.outputTokens)}</td>
    <td><Cost row={row} /></td>
  </>;
}

interface Props { report: (error: unknown) => void; clearError: () => void }

export function AssistantUsage({ report, clearError }: Props) {
  return <div className="assistant-administration">
    <AssistantQuotas report={report} clearError={clearError} />
    <AssistantCosts report={report} clearError={clearError} />
  </div>;
}

const quotaPath = '/admin/assistant-quota';
const quotaLabels: Record<AssistantQuotaStatus, string> = {
  available: 'Disponible', near: 'Cerca del límite', reached: 'Cupo alcanzado', paused: 'Pausado',
};

function AssistantQuotas({ report, clearError }: Props) {
  const [quota, setQuota] = useState<AssistantQuotaReport | null>(null);
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    const controller = new AbortController();
    request<AssistantQuotaReport>(quotaPath, 'GET', undefined, controller.signal)
      .then(setQuota).catch(error => { if (!controller.signal.aborted) report(error); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [report]);

  return <section className="admin-card usage-report" aria-label="Cupo mensual de IA">
    <h2>Cupo mensual de IA</h2>
    <p>Cada conversación atendida automáticamente cuenta una vez por mes UTC. Un cupo de 0 pausa las respuestas automáticas.</p>
    {loading ? <p role="status">Consultando cupos…</p> : quota ? <>
      <p>Mes actual (UTC) <time dateTime={quota.month}>{quota.month}</time></p>
      {quota.businesses.length ? <div className="usage-table-wrap" role="region" aria-label="Cupos por negocio" tabIndex={0}>
        <table className="usage-table">
          <thead><tr><th scope="col">Negocio</th><th scope="col">Conversaciones del mes</th><th scope="col">Estado</th><th scope="col">Cupo mensual</th></tr></thead>
          <tbody>{quota.businesses.map(row => <QuotaEditor key={row.businessId} row={row} report={report} clearError={clearError}
            onSave={saved => setQuota(current => current && { ...current, businesses: current.businesses.map(item => item.businessId === saved.businessId ? saved : item) })} />)}</tbody>
        </table>
      </div> : <p>Aún no hay negocios registrados.</p>}
    </> : <p>No se pudieron cargar los cupos.</p>}
  </section>;
}

function QuotaEditor({ row, onSave, report, clearError }: Props & { row: AssistantQuotaRow; onSave: (result: AssistantQuotaRow) => void }) {
  const [draft, setDraft] = useState(String(row.limit));
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const limit = Number(draft);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !draft || !Number.isSafeInteger(limit) || limit < 0 || limit === row.limit) return;
    setBusy(true);
    setSaved(false);
    clearError();
    try {
      const result = await request<AssistantQuotaRow>(quotaPath, 'PUT', { businessId: row.businessId, limit });
      onSave(result);
      setSaved(true);
    } catch (error) { report(error); }
    finally { setBusy(false); }
  }

  return <tr>
    <th scope="row">{row.name}</th>
    <td>{number.format(row.used)}</td>
    <td>{quotaLabels[row.status]}</td>
    <td><form className="quota-editor" onSubmit={submit}>
      <input aria-label={`Cupo de ${row.name}`} type="number" min="0" step="1" required value={draft} disabled={busy}
        onChange={event => { setDraft(event.target.value); setSaved(false); }} />
      <button className="secondary" aria-label={`Guardar cupo de ${row.name}`}
        disabled={busy || !draft || !Number.isSafeInteger(limit) || limit < 0 || limit === row.limit}>{busy ? 'Guardando…' : 'Guardar'}</button>
      {saved && <span role="status">Guardado</span>}
    </form></td>
  </tr>;
}

function AssistantCosts({ report, clearError }: Props) {
  const [month, setMonth] = useState(() => new Date().toISOString().slice(0, 7));
  const [rows, setRows] = useState<AssistantUsageRow[] | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const controller = new AbortController();
    setRows(null);
    if (!month) { setLoading(false); return; }
    setLoading(true);
    request<AssistantUsageRow[]>(`/admin/assistant-usage?${new URLSearchParams({ month })}`, 'GET', undefined, controller.signal).then(setRows)
      .catch(error => { if (!wasAborted(error)) report(error); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [month, report]);

  const total = rows?.reduce((sum, row) => ({ ...sum, previewRequests: sum.previewRequests + row.previewRequests,
    automaticRequests: sum.automaticRequests + row.automaticRequests, transcriptionRequests: sum.transcriptionRequests + row.transcriptionRequests,
    inputTokens: sum.inputTokens + row.inputTokens,
    cachedTokens: sum.cachedTokens + row.cachedTokens, outputTokens: sum.outputTokens + row.outputTokens,
    estimatedNanoUsd: sum.estimatedNanoUsd + row.estimatedNanoUsd, unpricedRequests: sum.unpricedRequests + row.unpricedRequests,
  }), { businessId: '', name: 'Total', previewRequests: 0, automaticRequests: 0, transcriptionRequests: 0, inputTokens: 0,
    cachedTokens: 0, outputTokens: 0, estimatedNanoUsd: 0, unpricedRequests: 0 });

  return <section className="admin-card usage-report" aria-label="Uso de OpenAI">
    <div className="usage-toolbar"><h2>Consumo de OpenAI</h2>
      <label>Mes (UTC)<input type="month" value={month} onChange={event => { clearError(); setMonth(event.target.value); }} /></label>
    </div>
    {loading ? <p role="status">Consultando consumo…</p> : rows?.length ? <>
      <div className="usage-table-wrap" role="region" aria-label="Consumo por negocio" tabIndex={0}>
        <table className="usage-table">
          <thead><tr><th scope="col">Negocio</th><th scope="col">Pruebas</th><th scope="col">Automáticas</th><th scope="col">Transcripciones</th>
            <th scope="col">Tokens de entrada</th><th scope="col">En caché</th><th scope="col">Tokens de salida</th><th scope="col">Gasto estimado</th></tr></thead>
          <tbody>{rows.map(row => <tr key={row.businessId}><th scope="row">{row.name}</th>{counts(row)}</tr>)}</tbody>
          {total && <tfoot><tr><th scope="row">{total.name}</th>{counts(total)}</tr></tfoot>}
        </table>
      </div>
      <p>La entrada incluye los tokens en caché. La estimación usa las tarifas de OpenAI registradas para cada solicitud.</p>
    </> : <p>{month ? rows ? 'Aún no hay negocios registrados.' : 'No se pudo cargar el consumo.' : 'Selecciona un mes.'}</p>}
  </section>;
}
