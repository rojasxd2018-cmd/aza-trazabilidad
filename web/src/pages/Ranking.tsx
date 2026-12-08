import { useState } from 'react';
import { Estado, Exportar, Head, useApi } from '../ui';

interface Fila {
  posicion: number | null; id_operador: number | null; operador: string; activo: boolean; batches_asignados: number;
  inspecciones: number; aprobadas: number; rechazadas: number; sin_receta: number; tasa_aprobacion: number | null;
}

const PERIODOS: [string, string][] = [['24h', 'Últimas 24 horas'], ['7d', 'Últimos 7 días'], ['30d', 'Últimos 30 días'], ['todo', 'Todo el historial']];

/** Ranking de operadores por tasa de aprobación (supervisor y administrador). Se actualiza solo cada 10 s. */
export default function Ranking() {
  const [periodo, setPeriodo] = useState('7d');
  const { data, error, loading } = useApi<{ items: Fila[]; generado: string }>(`/api/ranking-operadores?periodo=${periodo}`, 10_000);
  return (
    <>
      <Head title="Ranking de operadores" tags="Supervisión · desempeño por operador" />
      <div className="row">
        <label htmlFor="rp" style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>Periodo
          <select id="rp" value={periodo} onChange={(e) => setPeriodo(e.target.value)} style={{ width: 'auto' }}>
            {PERIODOS.map(([v, t]) => <option key={v} value={v}>{t}</option>)}
          </select>
        </label>
        <span className="sp" />
        <Exportar path={`/api/informes/ranking?periodo=${periodo}`} base="ranking_operadores" />
      </div>
      <Estado error={error} loading={loading} data={data}>
        <div className="tablewrap">
          <table>
            <thead>
              <tr>
                <th className="num">Pos.</th><th>Operador</th><th className="num">Batches</th><th className="num">Inspecciones</th>
                <th className="num">Aprobadas</th><th className="num">Rechazadas</th><th>Tasa de aprobación</th>
              </tr>
            </thead>
            <tbody>
              {data?.items.map((x) => (
                <tr key={x.id_operador ?? 'sin'}>
                  <td className="num">{x.posicion ?? '—'}</td>
                  <td>{x.operador}{!x.activo && <span className="pill neutral" style={{ marginLeft: 8 }}>inactivo</span>}</td>
                  <td className="num">{x.id_operador == null ? '—' : x.batches_asignados}</td>
                  <td className="num">{x.inspecciones}</td>
                  <td className="num">{x.aprobadas}</td>
                  <td className="num">{x.rechazadas}</td>
                  <td style={{ minWidth: 200 }}>
                    {x.tasa_aprobacion == null ? <span className="hint">Sin inspecciones evaluadas</span> : (
                      <div className="bar" style={{ gridTemplateColumns: '1fr 60px' }}>
                        <div className="track" role="img" aria-label={`${x.operador}: ${x.tasa_aprobacion}% de aprobación`}>
                          <div className="fill" style={{ width: `${Math.min(100, x.tasa_aprobacion)}%`, background: 'var(--good)' }} />
                        </div>
                        <span className="mono">{String(x.tasa_aprobacion).replace('.', ',')}%</span>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
              {data && !data.items.length && <tr><td colSpan={7} className="hint">No hay operadores registrados.</td></tr>}
            </tbody>
          </table>
        </div>
        <p className="hint">
          La tasa de aprobación considera solo las inspecciones evaluadas contra una receta (aprobadas + rechazadas). Cada inspección se atribuye
          al operador que tenía asignado el batch cuando se capturó; las de batches sin operador aparecen en «Sin operador asignado».
        </p>
      </Estado>
    </>
  );
}
