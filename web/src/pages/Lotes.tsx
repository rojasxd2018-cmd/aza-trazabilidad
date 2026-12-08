import { useState, type FormEvent } from 'react';
import { api, fdt } from '../api';
import { useAuth } from '../App';
import { Estado, Head, Msg, useAccion, useApi } from '../ui';

interface Lote { id_lote: number; codigo: string; descripcion: string | null; fecha_creacion: string; batches: number }
interface Batch { id_batch: number; codigo: string; estado: string; cantidad_palanquillas: number; id_lote: number; lote: string; id_receta: number | null; receta: string | null; inspecciones: number; id_operador: number | null; operador: string | null }
interface Receta { id_receta: number; codigo: string; descripcion: string; activa: boolean }

const ESTADOS = ['PLANIFICADO', 'EN_PROCESO', 'FINALIZADO', 'CANCELADO'];

/** CU-07: lotes y batches (administrador crea/edita; supervisor solo lee). */
export default function Lotes() {
  const { user } = useAuth();
  const edita = user?.rol === 'ADMINISTRADOR';
  const lotes = useApi<Lote[]>('/api/lotes');
  const batches = useApi<Batch[]>('/api/batches');
  const recetas = useApi<Receta[]>('/api/recetas');
  const operadores = useApi<{ id: number; nombre: string }[]>('/api/operadores');
  const aA = useAccion();
  const aL = useAccion();
  const aB = useAccion();
  const [lote, setLote] = useState({ codigo: '', descripcion: '' });
  const [b, setB] = useState({ id_batch: 0, codigo: '', id_lote: 0, id_receta: '', cantidad: '', estado: 'EN_PROCESO' });

  const crearLote = (e: FormEvent) => {
    e.preventDefault();
    aL.run(async () => {
      await api('/api/lotes', { method: 'POST', body: { codigo: lote.codigo, descripcion: lote.descripcion || undefined } });
      setLote({ codigo: '', descripcion: '' }); lotes.reload();
      return 'Lote registrado';
    });
  };

  const guardarBatch = (e: FormEvent) => {
    e.preventDefault();
    aB.run(async () => {
      const body = {
        codigo: b.codigo, id_lote: Number(b.id_lote || lotes.data?.[0]?.id_lote), id_receta: b.id_receta ? Number(b.id_receta) : null,
        cantidad_palanquillas: Number(b.cantidad), estado: b.estado,
      };
      if (b.id_batch) await api(`/api/batches/${b.id_batch}`, { method: 'PUT', body });
      else await api('/api/batches', { method: 'POST', body });
      setB({ id_batch: 0, codigo: '', id_lote: 0, id_receta: '', cantidad: '', estado: 'EN_PROCESO' });
      batches.reload(); lotes.reload();
      return 'Batch guardado';
    });
  };

  const asignar = (id: number, valor: string) =>
    aA.run(async () => {
      await api(`/api/batches/${id}/operador`, { method: 'PUT', body: { id_operador: valor ? Number(valor) : null } });
      batches.reload();
      return valor ? 'Operador asignado al batch' : 'Se quitó la asignación del batch';
    });

  const editar = (x: Batch) => setB({ id_batch: x.id_batch, codigo: x.codigo, id_lote: x.id_lote, id_receta: x.id_receta ? String(x.id_receta) : '', cantidad: String(x.cantidad_palanquillas), estado: x.estado });

  return (
    <>
      <Head title="Lotes y batches" tags="CU-07 · H-U 05 · R/F 06, 07" />
      <Estado error={lotes.error ?? batches.error} loading={lotes.loading || batches.loading} data={lotes.data && batches.data}>
        {edita && (
          <form className="panel grid" onSubmit={crearLote}>
            <label htmlFor="lc">Código de lote<input id="lc" required maxLength={30} value={lote.codigo} onChange={(e) => setLote({ ...lote, codigo: e.target.value })} /></label>
            <label htmlFor="ld">Descripción<input id="ld" maxLength={200} value={lote.descripcion} onChange={(e) => setLote({ ...lote, descripcion: e.target.value })} /></label>
            <button className="btn primary" disabled={aL.busy}>Registrar lote</button>
          </form>
        )}
        <Msg ok={aL.ok} err={aL.err} />
        <div className="tablewrap">
          <table>
            <thead><tr><th>Lote</th><th>Descripción</th><th>Creado</th><th className="num">Batches</th></tr></thead>
            <tbody>{lotes.data?.map((l) => <tr key={l.id_lote}><td className="mono">{l.codigo}</td><td>{l.descripcion ?? '—'}</td><td className="mono">{fdt(l.fecha_creacion)}</td><td className="num">{l.batches}</td></tr>)}</tbody>
          </table>
        </div>

        <h2>Batches</h2>
        {edita && (
          <form className="panel grid" onSubmit={guardarBatch}>
            <label htmlFor="bc">Código de batch<input id="bc" required maxLength={30} value={b.codigo} onChange={(e) => setB({ ...b, codigo: e.target.value })} /></label>
            <label htmlFor="bl">Lote
              <select id="bl" value={b.id_lote || lotes.data?.[0]?.id_lote || ''} onChange={(e) => setB({ ...b, id_lote: Number(e.target.value) })}>
                {lotes.data?.map((l) => <option key={l.id_lote} value={l.id_lote}>{l.codigo}</option>)}
              </select>
            </label>
            <label htmlFor="br">Receta
              <select id="br" value={b.id_receta} onChange={(e) => setB({ ...b, id_receta: e.target.value })}>
                <option value="">Sin receta</option>
                {recetas.data?.filter((r) => r.activa || String(r.id_receta) === b.id_receta).map((r) => <option key={r.id_receta} value={r.id_receta}>{r.codigo}</option>)}
              </select>
            </label>
            <label htmlFor="bq">Palanquillas<input id="bq" required type="number" min={1} value={b.cantidad} onChange={(e) => setB({ ...b, cantidad: e.target.value })} /></label>
            <label htmlFor="be">Estado
              <select id="be" value={b.estado} onChange={(e) => setB({ ...b, estado: e.target.value })}>{ESTADOS.map((s) => <option key={s}>{s}</option>)}</select>
            </label>
            <div className="row">
              <button className="btn primary" disabled={aB.busy}>{b.id_batch ? 'Guardar cambios' : 'Registrar batch'}</button>
              {b.id_batch > 0 && <button type="button" className="btn" onClick={() => setB({ id_batch: 0, codigo: '', id_lote: 0, id_receta: '', cantidad: '', estado: 'EN_PROCESO' })}>Cancelar</button>}
            </div>
          </form>
        )}
        <Msg ok={aB.ok} err={aB.err} />
        <Msg ok={aA.ok} err={aA.err} />
        <div className="tablewrap">
          <table>
            <thead><tr><th>Batch</th><th>Lote</th><th>Receta</th><th className="num">Palanquillas</th><th>Estado</th><th className="num">Inspecciones</th><th>Operador asignado</th>{edita && <th />}</tr></thead>
            <tbody>
              {batches.data?.map((x) => (
                <tr key={x.id_batch}>
                  <td className="mono">{x.codigo}</td><td className="mono">{x.lote}</td><td>{x.receta ?? <span className="pill SIN_RECETA">SIN RECETA</span>}</td>
                  <td className="num">{x.cantidad_palanquillas}</td><td><span className="pill neutral">{x.estado}</span></td><td className="num">{x.inspecciones}</td>
                  <td>
                    <select aria-label={`Operador del batch ${x.codigo}`} value={x.id_operador ?? ''} disabled={aA.busy} onChange={(e) => asignar(x.id_batch, e.target.value)} style={{ width: 'auto', minWidth: 150 }}>
                      <option value="">Sin asignar</option>
                      {x.id_operador != null && !operadores.data?.some((o) => o.id === x.id_operador) && <option value={x.id_operador}>{x.operador} (inactivo)</option>}
                      {operadores.data?.map((o) => <option key={o.id} value={o.id}>{o.nombre}</option>)}
                    </select>
                  </td>
                  {edita && <td><button className="btn small" onClick={() => editar(x)}>Editar</button></td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!edita && <p className="hint">Como supervisor puedes asignar operadores a los batches; el resto es de solo lectura.</p>}
      </Estado>
    </>
  );
}
