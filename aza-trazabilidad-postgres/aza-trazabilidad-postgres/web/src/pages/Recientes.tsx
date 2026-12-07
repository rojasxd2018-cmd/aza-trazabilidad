import { fdt, fnum } from '../api';
import { Estado, Head, Pill, useApi } from '../ui';

interface Item { id: number; id_externo: string; fecha: string; batch: string; lote: string; receta: string | null; angulo: number; estado: string; tol_min: number | null; tol_max: number | null }

/** CU-02 (operador): ultimo resultado + ultimas 24 horas. Se actualiza solo cada 10 s. */
export default function Recientes() {
  const { data, error, loading } = useApi<{ ultima: Item | null; items: Item[]; generado: string }>('/api/inspecciones/recientes', 10_000);
  const u = data?.ultima;
  return (
    <>
      <Head title="Resultados recientes" tags="CU-02 · H-U 01 · R/F 11, 12, 15" />
      <Estado error={error} loading={loading} data={data}>
        <section className="panel last" aria-live="polite">
          {u ? (
            <>
              <div>
                <p className="hint">Última inspección</p>
                <div className="big">{fnum(u.angulo)}°</div>
                <p style={{ margin: '8px 0 0' }}><Pill estado={u.estado} /></p>
              </div>
              <dl>
                <dt>Batch</dt><dd className="mono">{u.batch}</dd>
                <dt>Lote</dt><dd className="mono">{u.lote}</dd>
                <dt>Receta</dt><dd>{u.receta ?? 'Sin receta asociada'}</dd>
                <dt>Tolerancia</dt><dd className="mono">{u.tol_min != null ? `${fnum(u.tol_min, 1)}° – ${fnum(u.tol_max, 1)}°` : '—'}</dd>
                <dt>Fecha y hora</dt><dd className="mono">{fdt(u.fecha)}</dd>
              </dl>
            </>
          ) : <p>No hay inspecciones en las últimas 24 horas.</p>}
        </section>
        <div className="row">
          <h2>Últimas 24 horas</h2><span className="sp" />
          <span className="hint">Se actualiza cada 10 s{data ? ` · ${fdt(data.generado)}` : ''}</span>
        </div>
        <div className="tablewrap">
          <table>
            <thead><tr><th>Fecha y hora</th><th>Batch</th><th>Receta</th><th className="num">Medición</th><th>Tolerancia</th><th>Estado</th></tr></thead>
            <tbody>
              {data?.items.map((i) => (
                <tr key={i.id}>
                  <td className="mono">{fdt(i.fecha)}</td><td className="mono">{i.batch}</td><td>{i.receta ?? '—'}</td>
                  <td className="num">{fnum(i.angulo)}°</td>
                  <td className="mono">{i.tol_min != null ? `${fnum(i.tol_min, 1)}° – ${fnum(i.tol_max, 1)}°` : '—'}</td>
                  <td><Pill estado={i.estado} /></td>
                </tr>
              ))}
              {data && !data.items.length && <tr><td colSpan={6} className="hint">Sin resultados.</td></tr>}
            </tbody>
          </table>
        </div>
      </Estado>
    </>
  );
}
