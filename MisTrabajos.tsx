import { fdt, fnum } from '../api';
import { Estado, Head, useApi } from '../ui';

interface Trabajo {
  batch: string; lote: string; receta: string | null; estado: string; asignado: string;
  tol_min: number | null; tol_max: number | null; inspecciones: number; aprobadas: number; rechazadas: number;
}

/** Operador: batches que el supervisor o el administrador le asignaron. Se actualiza solo cada 10 s. */
export default function MisTrabajos() {
  const { data, error, loading } = useApi<{ items: Trabajo[] }>('/api/mis-trabajos', 10_000);
  return (
    <>
      <Head title="Mis trabajos" tags="Batches asignados a mi usuario" />
      <Estado error={error} loading={loading} data={data}>
        {data && !data.items.length && <div className="alert warn" role="status">Todavía no tienes batches asignados. Tu supervisor los asigna en «Lotes y batches».</div>}
        <div className="accts">
          {data?.items.map((t) => (
            <section key={t.batch} className="panel" style={{ display: 'grid', gap: 8 }}>
              <div className="row"><b className="mono">{t.batch}</b><span className="pill neutral">{t.estado}</span></div>
              <dl>
                <dt>Lote</dt><dd className="mono">{t.lote}</dd>
                <dt>Receta</dt><dd>{t.receta ?? 'Sin receta asociada'}</dd>
                <dt>Tolerancia</dt><dd className="mono">{t.tol_min != null ? `${fnum(t.tol_min, 1)}° – ${fnum(t.tol_max, 1)}°` : '—'}</dd>
                <dt>Inspecciones</dt><dd>{t.inspecciones} ({t.aprobadas} aprobadas, {t.rechazadas} rechazadas)</dd>
                <dt>Asignado</dt><dd className="mono">{fdt(t.asignado)}</dd>
              </dl>
            </section>
          ))}
        </div>
      </Estado>
    </>
  );
}
