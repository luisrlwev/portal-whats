import { useEffect, useState } from 'react';
import { request, wasAborted } from '../client/api.ts';
import type { AssistantUsageRow } from '../types.ts';

const number = new Intl.NumberFormat('es-MX');
const dollars = new Intl.NumberFormat('es-MX', { style: 'currency', currency: 'USD', currencyDisplay: 'code', maximumFractionDigits: 8 });

function Cost({ row }: { row: AssistantUsageRow }) {
  const total = row.previewRequests + row.automaticRequests;
  if (total > 0 && row.unpricedRequests === total) return <span>Por estimar</span>;
  return <>{dollars.format(row.estimatedNanoUsd / 1_000_000_000)}
    {row.unpricedRequests > 0 && <small>{number.format(row.unpricedRequests)} por estimar</small>}</>;
}

function counts(row: AssistantUsageRow) {
  return <>
    <td>{number.format(row.previewRequests)}</td><td>{number.format(row.automaticRequests)}</td>
    <td>{number.format(row.inputTokens)}</td><td>{number.format(row.cachedTokens)}</td><td>{number.format(row.outputTokens)}</td>
    <td><Cost row={row} /></td>
  </>;
}

export function AssistantUsage({ agency = false, report, clearError }: { agency?: boolean; report: (error: unknown) => void; clearError: () => void }) {
  const [month, setMonth] = useState(() => new Date().toISOString().slice(0, 7));
  const [rows, setRows] = useState<AssistantUsageRow[] | null>(null);
  const [loading, setLoading] = useState(true);
  const path = agency ? '/admin/assistant-usage' : '/knowledge/assistant/usage';

  useEffect(() => {
    const controller = new AbortController();
    setRows(null);
    if (!month) { setLoading(false); return; }
    setLoading(true);
    request<AssistantUsageRow[]>(`${path}?${new URLSearchParams({ month })}`, 'GET', undefined, controller.signal).then(setRows)
      .catch(error => { if (!wasAborted(error)) report(error); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [month, path, report]);

  const total = rows?.reduce((sum, row) => ({ ...sum, previewRequests: sum.previewRequests + row.previewRequests,
    automaticRequests: sum.automaticRequests + row.automaticRequests, inputTokens: sum.inputTokens + row.inputTokens,
    cachedTokens: sum.cachedTokens + row.cachedTokens, outputTokens: sum.outputTokens + row.outputTokens,
    estimatedNanoUsd: sum.estimatedNanoUsd + row.estimatedNanoUsd, unpricedRequests: sum.unpricedRequests + row.unpricedRequests,
  }), { businessId: '', name: 'Total', previewRequests: 0, automaticRequests: 0, inputTokens: 0,
    cachedTokens: 0, outputTokens: 0, estimatedNanoUsd: 0, unpricedRequests: 0 });

  return <section className="admin-card usage-report" aria-label="Uso de OpenAI">
    <div className="usage-toolbar"><h2>Consumo de OpenAI</h2>
      <label>Mes (UTC)<input type="month" value={month} onChange={event => { clearError(); setMonth(event.target.value); }} /></label>
    </div>
    {loading ? <p role="status">Consultando consumo…</p> : rows?.length ? <>
      <div className="usage-table-wrap" role="region" aria-label="Consumo por negocio" tabIndex={0}>
        <table className="usage-table">
          <thead><tr><th scope="col">Negocio</th><th scope="col">Pruebas</th><th scope="col">Automáticas</th>
            <th scope="col">Tokens de entrada</th><th scope="col">En caché</th><th scope="col">Tokens de salida</th><th scope="col">Gasto estimado</th></tr></thead>
          <tbody>{rows.map(row => <tr key={row.businessId}><th scope="row">{row.name}</th>{counts(row)}</tr>)}</tbody>
          {agency && total && <tfoot><tr><th scope="row">{total.name}</th>{counts(total)}</tr></tfoot>}
        </table>
      </div>
      <p>La entrada incluye los tokens en caché. La estimación usa las tarifas de OpenAI registradas para cada solicitud.</p>
    </> : <p>{month ? rows ? 'Aún no hay negocios registrados.' : 'No se pudo cargar el consumo.' : 'Selecciona un mes.'}</p>}
  </section>;
}
