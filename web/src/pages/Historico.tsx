import { useState, type FormEvent } from 'react';
import { api, fdt, fnum } from '../api';
import { Drawer, Estado, Exportar, Head, Msg, Pill, useAccion, useApi } from '../ui';

interface Fila { id: number; id_externo: string; fecha: string; batch: string; lote: string; receta: string | null; angulo: number; estado: string }
interface Lista { total: number; page: number; pageSize: number; items: Fila[] }
interface Detalle {
  id: number; id_externo: string; fecha: string; estado: string; motivo: string; angulo: number; fuente: string | null;
  batch: string; cantidad_palanquillas: number; lote: string; lote_desc: string | null;
  receta: string | null; receta_desc: string | null; receta_version: number | null;
  tolerancia: { valor_min: number; valor_max: number } | null;
  parametros: { nombre: string; valor_min: number | null; valor_max: number | null; unidad: string | null }[];
  observaciones: { id: number; texto: string; fecha: string; autor: string }[];
  imagenes: { nombre: string; ruta: string; numero_frame: number; fps: number }[];
}

const FILTROS0 = { desde: '', hasta: '', lote: '', receta: '', estado: '' };

/** CU-03 / CU-04 / CU-10: historico con filtros, trazabilidad y observaciones. */
export default function Historico() {
  const [f, setF] = useState(FILTROS0);
  const [aplicado, setAplicado] = useState(FILTROS0);
  const [page, setPage] = useState(1);
  const [sel, setSel] = useState<number | null>(null);

  const qs = new URLSearchParams({ page: String(page), pageSize: '15' });
  if (aplicado.desde) qs.set('desde', new Date(`${aplicado.desde}T00:00:00`).toISOString());
  if (aplicado.hasta) qs.set('hasta', new Date(`${aplicado.hasta}T23:59:59.999`).toISOString());
  for (const k of ['lote', 'receta', 'estado'] as const) if (aplicado[k]) qs.set(k, aplicado[k]);

  const qf = new URLSearchParams(qs); // mismos filtros, sin paginación, para exportar todo lo filtrado
  qf.delete('page'); qf.delete('pageSize');
  const lista = useApi<Lista>(`/api/inspecciones?${qs}`);
  const lotes = useApi<{ codigo: string }[]>('/api/lotes');
  const recetas = useApi<{ codigo: string }[]>('/api/recetas');
  const paginas = lista.data ? Math.max(1, Math.ceil(lista.data.total / lista.data.pageSize)) : 1;

  const aplicar = (e: FormEvent) => { e.preventDefault(); setPage(1); setAplicado(f); };
  const limpiar = () => { setF(FILTROS0); setAplicado(FILTROS0); setPage(1); };

  return (
    <>
      <Head title="Histórico de inspecciones" tags="CU-03, CU-04, CU-10 · H-U 02, 03 · R/F 09, 10, 13, 15, 16" />
      <form className="panel grid" onSubmit={aplicar} aria-label="Filtros">
        <label htmlFor="fd">Desde<input id="fd" type="date" value={f.desde} onChange={(e) => setF({ ...f, desde: e.target.value })} /></label>
        <label htmlFor="fh">Hasta<input id="fh" type="date" value={f.hasta} onChange={(e) => setF({ ...f, hasta: e.target.value })} /></label>
        <label htmlFor="fl">Lote
          <select id="fl" value={f.lote} onChange={(e) => setF({ ...f, lote: e.target.value })}>
            <option value="">Todos</option>{lotes.data?.map((l) => <option key={l.codigo}>{l.codigo}</option>)}
          </select>
        </label>
        <label htmlFor="fr">Receta
          <select id="fr" value={f.receta} onChange={(e) => setF({ ...f, receta: e.target.value })}>
            <option value="">Todas</option>{recetas.data?.map((r) => <option key={r.codigo}>{r.codigo}</option>)}
          </select>
        </label>
        <label htmlFor="fe">Estado
          <select id="fe" value={f.estado} onChange={(e) => setF({ ...f, estado: e.target.value })}>
            <option value="">Todos</option><option value="APROBADO">Aprobado</option><option value="RECHAZADO">Rechazado</option><option value="SIN_RECETA">Sin receta</option>
          </select>
        </label>
        <div className="row"><button className="btn primary">Filtrar</button><button type="button" className="btn" onClick={limpiar}>Limpiar</button></div>
      </form>

      <Estado error={lista.error} loading={lista.loading} data={lista.data}>
        <div className="tablewrap">
          <table>
            <thead><tr><th>Fecha y hora</th><th>ID externo</th><th>Lote</th><th>Batch</th><th>Receta</th><th className="num">Medición</th><th>Estado</th></tr></thead>
            <tbody>
              {lista.data?.items.map((i) => (
                <tr key={i.id} className="click" tabIndex={0} aria-label={`Abrir trazabilidad de ${i.id_externo}`}
                  onClick={() => setSel(i.id)} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSel(i.id); } }}>
                  <td className="mono">{fdt(i.fecha)}</td><td className="mono">{i.id_externo}</td><td className="mono">{i.lote}</td><td className="mono">{i.batch}</td>
                  <td>{i.receta ?? '—'}</td><td className="num">{fnum(i.angulo)}°</td><td><Pill estado={i.estado} /></td>
                </tr>
              ))}
              {lista.data && !lista.data.items.length && <tr><td colSpan={7} className="hint">Ninguna inspección coincide con los filtros.</td></tr>}
            </tbody>
          </table>
        </div>
        <div className="pager">
          <Exportar path={`/api/informes/inspecciones?${qf}`} base="inspecciones" />
          <span className="sp" />
          <span className="hint">{lista.data?.total ?? 0} inspecciones · página {page} de {paginas}</span>
          <button className="btn small" disabled={page <= 1} onClick={() => setPage(page - 1)}>Anterior</button>
          <button className="btn small" disabled={page >= paginas} onClick={() => setPage(page + 1)}>Siguiente</button>
        </div>
      </Estado>
      {sel != null && <Traza id={sel} onClose={() => setSel(null)} />}
    </>
  );
}

function Traza({ id, onClose }: { id: number; onClose: () => void }) {
  const { data, error, loading, reload } = useApi<Detalle>(`/api/inspecciones/${id}`);
  const [texto, setTexto] = useState('');
  const acc = useAccion();
  const guardar = (e: FormEvent) => {
    e.preventDefault();
    acc.run(async () => {
      await api(`/api/inspecciones/${id}/observaciones`, { method: 'POST', body: { texto } });
      setTexto(''); reload();
      return 'Observación guardada';
    });
  };
  return (
    <Drawer titulo={data ? `Trazabilidad ${data.id_externo}` : 'Trazabilidad'} onClose={onClose}>
      <Estado error={error} loading={loading} data={data}>
        {data && (
          <>
            <dl>
              <dt>Estado</dt><dd><Pill estado={data.estado} /></dd>
              <dt>Medición angular</dt><dd className="mono">{fnum(data.angulo)}°</dd>
              <dt>Motivo</dt><dd>{data.motivo}</dd>
              <dt>Fecha y hora</dt><dd className="mono">{fdt(data.fecha)}</dd>
              <dt>Lote</dt><dd>{data.lote}{data.lote_desc ? ` · ${data.lote_desc}` : ''}</dd>
              <dt>Batch</dt><dd>{data.batch} · {data.cantidad_palanquillas} palanquillas</dd>
              <dt>Receta</dt><dd>{data.receta ? `${data.receta} · ${data.receta_desc} (v${data.receta_version})` : 'Sin receta asociada'}</dd>
              {data.tolerancia && <><dt>Tolerancia</dt><dd className="mono">{fnum(data.tolerancia.valor_min, 1)}° – {fnum(data.tolerancia.valor_max, 1)}°</dd></>}
              {data.parametros.filter((p) => p.nombre !== 'TOLERANCIA_ANGULAR').length > 0 && (
                <><dt>Parámetros</dt><dd>{data.parametros.filter((p) => p.nombre !== 'TOLERANCIA_ANGULAR').map((p) => <div key={p.nombre}>{p.nombre}: {p.valor_min}{p.valor_max !== p.valor_min ? `–${p.valor_max}` : ''} {p.unidad}</div>)}</dd></>
              )}
              <dt>Fuente</dt><dd className="mono">{data.fuente ?? '—'}</dd>
              {data.imagenes.length > 0 && <><dt>Imagen</dt><dd className="mono">{data.imagenes[0].ruta} (frame {data.imagenes[0].numero_frame}, {data.imagenes[0].fps} fps)</dd></>}
            </dl>
            <section>
              <h3 style={{ marginBottom: 8 }}>Observaciones</h3>
              {data.observaciones.map((o) => <div className="obs" key={o.id}>{o.texto}<br /><small>{o.autor} · {fdt(o.fecha)}</small></div>)}
              {!data.observaciones.length && <p className="hint">Sin observaciones.</p>}
              <form onSubmit={guardar} style={{ marginTop: 12, display: 'grid', gap: 8 }}>
                <label htmlFor="ot">Nueva observación<textarea id="ot" required maxLength={1000} value={texto} onChange={(e) => setTexto(e.target.value)} /></label>
                <Msg ok={acc.ok} err={acc.err} />
                <button className="btn primary" disabled={acc.busy || !texto.trim()}>Guardar observación</button>
              </form>
            </section>
          </>
        )}
      </Estado>
    </Drawer>
  );
}
