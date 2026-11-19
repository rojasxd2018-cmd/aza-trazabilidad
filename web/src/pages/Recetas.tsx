import { useState, type FormEvent } from 'react';
import { api, fnum } from '../api';
import { useAuth } from '../App';
import { Estado, Head, Msg, useAccion, useApi } from '../ui';

interface Param { nombre: string; valor_min: number | null; valor_max: number | null; unidad: string | null }
interface Receta {
  id_receta: number; codigo: string; descripcion: string; espesor: number; unidad_espesor: string; version: number; activa: boolean;
  id_producto: number; id_materialidad: number; producto: string; materialidad: string;
  tolerancia_min: number | null; tolerancia_max: number | null; parametros: Param[];
}
interface Cat { productos: { id_producto: number; nombre: string }[]; materialidades: { id_materialidad: number; nombre: string }[] }

const num = (s: string) => Number(s.replace(',', '.'));
const vacia = { id_receta: 0, codigo: '', descripcion: '', espesor: '', tol_min: '', tol_max: '', id_producto: 0, id_materialidad: 0, parametros: [] as { nombre: string; min: string; max: string; unidad: string }[] };

/** CU-06: recetas y parametros (administrador crea/edita; supervisor solo lee). */
export default function Recetas() {
  const { user } = useAuth();
  const edita = user?.rol === 'ADMINISTRADOR';
  const lista = useApi<Receta[]>('/api/recetas');
  const cat = useApi<Cat>('/api/catalogos');
  const [form, setForm] = useState<typeof vacia | null>(null);
  const acc = useAccion();

  const abrir = (r?: Receta) => {
    acc.clear();
    setForm(r ? {
      id_receta: r.id_receta, codigo: r.codigo, descripcion: r.descripcion, espesor: String(r.espesor),
      tol_min: String(r.tolerancia_min ?? ''), tol_max: String(r.tolerancia_max ?? ''),
      id_producto: r.id_producto, id_materialidad: r.id_materialidad,
      parametros: r.parametros.map((p) => ({ nombre: p.nombre, min: p.valor_min?.toString() ?? '', max: p.valor_max?.toString() ?? '', unidad: p.unidad ?? '' })),
    } : { ...vacia, id_producto: cat.data?.productos[0]?.id_producto ?? 0, id_materialidad: cat.data?.materialidades[0]?.id_materialidad ?? 0 });
  };

  const guardar = (e: FormEvent) => {
    e.preventDefault();
    if (!form) return;
    acc.run(async () => {
      const body = {
        codigo: form.codigo, descripcion: form.descripcion, id_producto: form.id_producto, id_materialidad: form.id_materialidad,
        espesor: num(form.espesor), unidad_espesor: 'mm', tolerancia_min: num(form.tol_min), tolerancia_max: num(form.tol_max),
        parametros: form.parametros.filter((p) => p.nombre.trim()).map((p) => ({ nombre: p.nombre, valor_min: p.min === '' ? null : num(p.min), valor_max: p.max === '' ? null : num(p.max), unidad: p.unidad || null })),
      };
      if (form.id_receta) await api(`/api/recetas/${form.id_receta}`, { method: 'PUT', body });
      else await api('/api/recetas', { method: 'POST', body });
      setForm(null); lista.reload();
      return 'Receta guardada';
    });
  };

  const baja = (r: Receta) => acc.run(async () => {
    await api(`/api/recetas/${r.id_receta}/activa`, { method: 'PATCH', body: { activa: !r.activa } });
    lista.reload();
  });

  const setP = (i: number, k: 'nombre' | 'min' | 'max' | 'unidad', v: string) =>
    setForm((f) => f && { ...f, parametros: f.parametros.map((p, j) => (j === i ? { ...p, [k]: v } : p)) });

  return (
    <>
      <Head title="Recetas y parámetros" tags="CU-06 · H-U 04 · R/F 04, 05" />
      <Msg ok={acc.ok} err={!form ? acc.err : null} />
      {edita && !form && <div><button className="btn primary" onClick={() => abrir()}>Nueva receta</button></div>}
      {form && (
        <form className="panel" onSubmit={guardar} style={{ display: 'grid', gap: 14 }}>
          <h2>{form.id_receta ? `Editar receta ${form.codigo}` : 'Nueva receta'}</h2>
          <div className="grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(160px,1fr))', gap: 12 }}>
            <label htmlFor="rc">Código<input id="rc" required maxLength={30} value={form.codigo} onChange={(e) => setForm({ ...form, codigo: e.target.value })} /></label>
            <label htmlFor="rd" style={{ gridColumn: 'span 2' }}>Descripción<input id="rd" required maxLength={200} value={form.descripcion} onChange={(e) => setForm({ ...form, descripcion: e.target.value })} /></label>
            <label htmlFor="rp">Producto
              <select id="rp" value={form.id_producto} onChange={(e) => setForm({ ...form, id_producto: Number(e.target.value) })}>{cat.data?.productos.map((p) => <option key={p.id_producto} value={p.id_producto}>{p.nombre}</option>)}</select>
            </label>
            <label htmlFor="rm">Materialidad
              <select id="rm" value={form.id_materialidad} onChange={(e) => setForm({ ...form, id_materialidad: Number(e.target.value) })}>{cat.data?.materialidades.map((m) => <option key={m.id_materialidad} value={m.id_materialidad}>{m.nombre}</option>)}</select>
            </label>
            <label htmlFor="re">Espesor (mm)<input id="re" required inputMode="decimal" value={form.espesor} onChange={(e) => setForm({ ...form, espesor: e.target.value })} /></label>
            <label htmlFor="rn">Ángulo mínimo (°)<input id="rn" required inputMode="decimal" value={form.tol_min} onChange={(e) => setForm({ ...form, tol_min: e.target.value })} /></label>
            <label htmlFor="rx">Ángulo máximo (°)<input id="rx" required inputMode="decimal" value={form.tol_max} onChange={(e) => setForm({ ...form, tol_max: e.target.value })} /></label>
          </div>
          <div>
            <h3 style={{ marginBottom: 8 }}>Otros parámetros</h3>
            {form.parametros.map((p, i) => (
              <div className="params" key={i} style={{ marginBottom: 8 }}>
                <label>Nombre<input value={p.nombre} onChange={(e) => setP(i, 'nombre', e.target.value)} /></label>
                <label>Mín.<input inputMode="decimal" value={p.min} onChange={(e) => setP(i, 'min', e.target.value)} /></label>
                <label>Máx.<input inputMode="decimal" value={p.max} onChange={(e) => setP(i, 'max', e.target.value)} /></label>
                <label>Unidad<input value={p.unidad} onChange={(e) => setP(i, 'unidad', e.target.value)} /></label>
                <button type="button" className="btn small danger" onClick={() => setForm({ ...form, parametros: form.parametros.filter((_, j) => j !== i) })}>Quitar</button>
              </div>
            ))}
            <button type="button" className="btn small" onClick={() => setForm({ ...form, parametros: [...form.parametros, { nombre: '', min: '', max: '', unidad: '' }] })}>Agregar parámetro</button>
          </div>
          <Msg err={acc.err} />
          <div className="row"><button className="btn primary" disabled={acc.busy}>Guardar</button><button type="button" className="btn" onClick={() => setForm(null)}>Cancelar</button></div>
        </form>
      )}
      <Estado error={lista.error} loading={lista.loading} data={lista.data}>
        <div className="tablewrap">
          <table>
            <thead><tr><th>Código</th><th>Descripción</th><th>Material</th><th className="num">Espesor</th><th>Tolerancia angular</th><th>Parámetros</th><th>Estado</th>{edita && <th />}</tr></thead>
            <tbody>
              {lista.data?.map((r) => (
                <tr key={r.id_receta}>
                  <td className="mono">{r.codigo} <small style={{ color: 'var(--muted)' }}>v{r.version}</small></td><td>{r.descripcion}</td><td>{r.materialidad}</td>
                  <td className="num">{fnum(r.espesor, 1)} {r.unidad_espesor}</td>
                  <td className="mono">{fnum(r.tolerancia_min, 1)}° – {fnum(r.tolerancia_max, 1)}°</td>
                  <td>{r.parametros.map((p) => <div key={p.nombre}>{p.nombre}: {p.valor_min}{p.valor_max !== p.valor_min ? `–${p.valor_max}` : ''} {p.unidad}</div>)}{!r.parametros.length && '—'}</td>
                  <td><span className={`pill ${r.activa ? 'on' : 'off'}`}>{r.activa ? 'ACTIVA' : 'DE BAJA'}</span></td>
                  {edita && <td><div className="row"><button className="btn small" onClick={() => abrir(r)}>Editar</button><button className="btn small" onClick={() => baja(r)}>{r.activa ? 'Dar de baja' : 'Reactivar'}</button></div></td>}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!edita && <p className="hint">Como supervisor tienes acceso de solo lectura.</p>}
      </Estado>
    </>
  );
}
