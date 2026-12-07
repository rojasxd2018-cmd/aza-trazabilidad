import { useState, type FormEvent } from 'react';
import { api, fdt, type Rol } from '../api';
import { Estado, Head, Msg, useAccion, useApi } from '../ui';

interface U { id_usuario: number; nombre: string; apellido: string; rut: string | null; correo: string; rol: Rol; activo: boolean; debe_cambiar_clave: boolean }
interface F { id_fuente: number; nombre: string; activa: boolean; inspecciones: number; ultima_carga: string | null }
interface Aud { total: number; page: number; pageSize: number; items: { id: number; fecha: string; accion: string; tabla: string | null; id_registro: string | null; detalle: string | null; origen: string | null; usuario: string }[] }
interface Carga { id: number; recibido: string; id_externo: string | null; codigo_http: number; error: string | null; fuente: string | null }

type Tab = 'usuarios' | 'fuentes' | 'auditoria' | 'cargas';

/** CU-08 (usuarios y roles) + fuentes de captura, auditoria y registro de cargas. */
export default function UsuariosPage() {
  const [tab, setTab] = useState<Tab>('usuarios');
  const tabs: [Tab, string][] = [['usuarios', 'Usuarios'], ['fuentes', 'Fuentes de captura'], ['auditoria', 'Auditoría'], ['cargas', 'Registro de cargas']];
  return (
    <>
      <Head title="Usuarios y roles" tags="CU-08 · H-U 06, 09 · R/F 02, 03" />
      <div className="tabs" role="tablist">
        {tabs.map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)}>{l}</button>)}
      </div>
      {tab === 'usuarios' && <Usuarios />}
      {tab === 'fuentes' && <Fuentes />}
      {tab === 'auditoria' && <Auditoria />}
      {tab === 'cargas' && <Cargas />}
    </>
  );
}

function Usuarios() {
  const { data, error, loading, reload } = useApi<U[]>('/api/usuarios');
  const acc = useAccion();
  const [f, setF] = useState({ nombre: '', apellido: '', rut: '', correo: '', rol: 'OPERADOR' as Rol });
  const [clave, setClave] = useState<{ correo: string; clave: string } | null>(null);

  const crear = (e: FormEvent) => {
    e.preventDefault();
    acc.run(async () => {
      const r = await api<{ clave_temporal: string }>('/api/usuarios', { method: 'POST', body: { ...f, rut: f.rut || undefined } });
      setClave({ correo: f.correo, clave: r.clave_temporal });
      setF({ nombre: '', apellido: '', rut: '', correo: '', rol: 'OPERADOR' });
      reload();
    });
  };
  const patch = (u: U, body: object) => acc.run(async () => { await api(`/api/usuarios/${u.id_usuario}`, { method: 'PATCH', body }); reload(); });
  const reset = (u: U) => acc.run(async () => {
    const r = await api<{ clave_temporal: string }>(`/api/usuarios/${u.id_usuario}/reset-clave`, { method: 'POST' });
    setClave({ correo: u.correo, clave: r.clave_temporal });
  });

  return (
    <Estado error={error} loading={loading} data={data}>
      <form className="panel grid" onSubmit={crear}>
        <label htmlFor="un">Nombre<input id="un" required value={f.nombre} onChange={(e) => setF({ ...f, nombre: e.target.value })} /></label>
        <label htmlFor="ua">Apellido<input id="ua" required value={f.apellido} onChange={(e) => setF({ ...f, apellido: e.target.value })} /></label>
        <label htmlFor="ur">RUT (opcional)<input id="ur" placeholder="12.345.678-5" value={f.rut} onChange={(e) => setF({ ...f, rut: e.target.value })} /></label>
        <label htmlFor="uc">Correo<input id="uc" type="email" required value={f.correo} onChange={(e) => setF({ ...f, correo: e.target.value })} /></label>
        <label htmlFor="uo">Rol
          <select id="uo" value={f.rol} onChange={(e) => setF({ ...f, rol: e.target.value as Rol })}><option>OPERADOR</option><option>SUPERVISOR</option><option>ADMINISTRADOR</option></select>
        </label>
        <button className="btn primary" disabled={acc.busy}>Crear usuario</button>
      </form>
      <Msg err={acc.err} />
      {clave && (
        <div className="alert warn" role="status">
          Clave temporal de <b>{clave.correo}</b>: <code className="mono">{clave.clave}</code>. Se muestra una sola vez; la persona deberá cambiarla en su primer acceso.
          {' '}<button className="link" onClick={() => setClave(null)}>Ocultar</button>
        </div>
      )}
      <div className="tablewrap">
        <table>
          <thead><tr><th>Nombre</th><th>Correo</th><th>RUT</th><th>Rol</th><th>Estado</th><th /></tr></thead>
          <tbody>
            {data?.map((u) => (
              <tr key={u.id_usuario}>
                <td>{u.nombre} {u.apellido}</td><td className="mono">{u.correo}</td><td className="mono">{u.rut ?? '—'}</td>
                <td>
                  <select aria-label={`Rol de ${u.correo}`} value={u.rol} onChange={(e) => patch(u, { rol: e.target.value })} style={{ width: 'auto' }}>
                    <option>OPERADOR</option><option>SUPERVISOR</option><option>ADMINISTRADOR</option>
                  </select>
                </td>
                <td><span className={`pill ${u.activo ? 'on' : 'off'}`}>{u.activo ? 'ACTIVO' : 'INACTIVO'}</span>{u.debe_cambiar_clave && <> <span className="pill SIN_RECETA">CLAVE TEMPORAL</span></>}</td>
                <td><div className="row">
                  <button className="btn small" onClick={() => patch(u, { activo: !u.activo })}>{u.activo ? 'Desactivar' : 'Activar'}</button>
                  <button className="btn small" onClick={() => reset(u)}>Restablecer clave</button>
                </div></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Estado>
  );
}

function Fuentes() {
  const { data, error, loading, reload } = useApi<F[]>('/api/fuentes');
  const acc = useAccion();
  const [nombre, setNombre] = useState('');
  const [key, setKey] = useState<{ nombre: string; key: string } | null>(null);
  const crear = (e: FormEvent) => {
    e.preventDefault();
    acc.run(async () => {
      const r = await api<{ api_key: string }>('/api/fuentes', { method: 'POST', body: { nombre } });
      setKey({ nombre, key: r.api_key }); setNombre(''); reload();
    });
  };
  const rotar = (x: F) => acc.run(async () => { const r = await api<{ api_key: string }>(`/api/fuentes/${x.id_fuente}/rotar`, { method: 'POST' }); setKey({ nombre: x.nombre, key: r.api_key }); });
  const alternar = (x: F) => acc.run(async () => { await api(`/api/fuentes/${x.id_fuente}`, { method: 'PATCH', body: { activa: !x.activa } }); reload(); });
  return (
    <Estado error={error} loading={loading} data={data}>
      <p className="hint">Cada fuente (cámara, línea o simulador) tiene su propia clave de API; solo puede enviar inspecciones (<span className="mono">POST /api/v1/inspecciones</span> con el encabezado <span className="mono">X-API-Key</span>). En la base solo se guarda el hash.</p>
      <form className="panel grid" onSubmit={crear}>
        <label htmlFor="fn">Nombre de la fuente<input id="fn" required maxLength={60} value={nombre} onChange={(e) => setNombre(e.target.value)} /></label>
        <button className="btn primary" disabled={acc.busy}>Crear fuente</button>
      </form>
      <Msg err={acc.err} />
      {key && <div className="alert warn" role="status">Clave de <b>{key.nombre}</b>: <code className="mono">{key.key}</code>. Cópiela ahora: no se vuelve a mostrar. <button className="link" onClick={() => setKey(null)}>Ocultar</button></div>}
      <div className="tablewrap">
        <table>
          <thead><tr><th>Fuente</th><th>Estado</th><th className="num">Inspecciones</th><th>Última carga</th><th /></tr></thead>
          <tbody>
            {data?.map((x) => (
              <tr key={x.id_fuente}>
                <td className="mono">{x.nombre}</td><td><span className={`pill ${x.activa ? 'on' : 'off'}`}>{x.activa ? 'ACTIVA' : 'DESACTIVADA'}</span></td>
                <td className="num">{x.inspecciones}</td><td className="mono">{fdt(x.ultima_carga)}</td>
                <td><div className="row"><button className="btn small" onClick={() => alternar(x)}>{x.activa ? 'Desactivar' : 'Activar'}</button><button className="btn small" onClick={() => rotar(x)}>Rotar clave</button></div></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Estado>
  );
}

function Auditoria() {
  const [page, setPage] = useState(1);
  const { data, error, loading } = useApi<Aud>(`/api/auditoria?page=${page}`);
  const paginas = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  return (
    <Estado error={error} loading={loading} data={data}>
      <div className="tablewrap">
        <table>
          <thead><tr><th>Fecha y hora</th><th>Usuario</th><th>Acción</th><th>Registro</th><th>Detalle</th><th>Origen</th></tr></thead>
          <tbody>
            {data?.items.map((a) => (
              <tr key={a.id}>
                <td className="mono">{fdt(a.fecha)}</td><td>{a.usuario}</td><td className="mono">{a.accion}</td>
                <td className="mono">{a.tabla ? `${a.tabla} #${a.id_registro ?? ''}` : '—'}</td><td className="mono" style={{ maxWidth: 320, overflowWrap: 'anywhere' }}>{a.detalle ?? '—'}</td><td className="mono">{a.origen ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="pager">
        <span className="hint">{data?.total ?? 0} eventos · página {page} de {paginas}</span>
        <button className="btn small" disabled={page <= 1} onClick={() => setPage(page - 1)}>Anterior</button>
        <button className="btn small" disabled={page >= paginas} onClick={() => setPage(page + 1)}>Siguiente</button>
      </div>
    </Estado>
  );
}

function Cargas() {
  const { data, error, loading } = useApi<Carga[]>('/api/cargas', 10_000);
  return (
    <Estado error={error} loading={loading} data={data}>
      <p className="hint">Últimas 50 cargas recibidas, incluidas las rechazadas (la carga original se conserva).</p>
      <div className="tablewrap">
        <table>
          <thead><tr><th>Recibido</th><th>Fuente</th><th>ID externo</th><th>Respuesta</th><th>Motivo</th></tr></thead>
          <tbody>
            {data?.map((c) => (
              <tr key={c.id}>
                <td className="mono">{fdt(c.recibido)}</td><td className="mono">{c.fuente ?? '—'}</td><td className="mono">{c.id_externo ?? '—'}</td>
                <td><span className={`pill ${c.codigo_http < 300 ? 'on' : 'off'}`}>{c.codigo_http}</span></td><td>{c.error ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Estado>
  );
}
