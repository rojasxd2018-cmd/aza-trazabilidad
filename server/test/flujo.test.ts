import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { Db } from '../src/db.js';
import { hashClave } from '../src/security.js';
import { DEMO_API_KEY, DEMO_CLAVE, seedBase, seedDemo } from '../src/seed.js';

let app: ReturnType<typeof buildApp>;
let db: Db;
const tokens: Record<string, string> = {};
const auth = (rol: string) => ({ Authorization: `Bearer ${tokens[rol]}` });
const get = (rol: string, url: string) => request(app).get(url).set(auth(rol));
const post = (rol: string, url: string, body: object = {}) => request(app).post(url).set(auth(rol)).send(body);
const captura = (id: string, batch: string, ang: number) =>
  request(app).post('/api/v1/inspecciones').set('X-API-Key', DEMO_API_KEY).send({ id_externo: id, batch, medicion_angular: ang });

beforeAll(async () => {
  db = await Db.open(':memory:');
  await seedBase(db);
  await seedDemo(db);
  // Un segundo operador activo para probar la asignación.
  const rolOp = (await db.get<{ id_rol: number }>("SELECT id_rol FROM rol WHERE nombre='OPERADOR'"))!.id_rol;
  await db.run(
    'INSERT INTO usuario (id_rol,nombre,apellido,correo,hash_clave,activo,debe_cambiar_clave,fecha_creacion) VALUES (?,?,?,?,?,1,0,?)',
    rolOp, 'Operador', 'dos', 'operador2@aza.demo', await hashClave(DEMO_CLAVE), new Date().toISOString(),
  );
  app = buildApp(db, loadConfig({ jwtSecret: 'x'.repeat(40), loginRateLimit: 1000 }));
  for (const [rol, correo] of [['operador', 'operador@aza.demo'], ['operador2', 'operador2@aza.demo'], ['supervisor', 'supervisor@aza.demo'], ['admin', 'admin@aza.demo']]) {
    const r = await request(app).post('/auth/login').send({ correo, clave: DEMO_CLAVE });
    expect(r.status).toBe(200);
    tokens[rol] = r.body.accessToken;
  }
}, 60_000);

const idReceta = async (cod: string) => (await db.get<{ id_receta: number }>('SELECT id_receta FROM receta WHERE codigo=?', cod))!.id_receta;

describe('flujo de proceso: ciclo completo por rol y etapa', () => {
  it('el administrador libera una orden: batch EN_PROCESO, etapa 2 y aviso de orden', async () => {
    const r = await post('admin', '/api/flujo/ordenes', { id_receta: await idReceta('R-65'), batch: 'B-0900', lote: 'L-2026', cantidad: 20 });
    expect(r.status).toBe(201);
    const d = (await get('supervisor', '/api/flujo/batches/B-0900')).body;
    expect(d.flujo).toMatchObject({ etapa: 2, estado: 'EN_PROCESO' });
    expect(d.batch.estado).toBe('EN_PROCESO');
    expect(d.receta).toMatchObject({ codigo: 'R-65', tol_min: 10, tol_max: 18 });
    expect(d.avisos[0]).toMatchObject({ origen: 'ADMINISTRADOR', tipo: 'Orden' });
  });

  it('orden duplicada 409, receta inexistente 422, cantidad inválida 422', async () => {
    const base = { id_receta: await idReceta('R-65'), lote: 'L-2026', cantidad: 20 };
    expect((await post('admin', '/api/flujo/ordenes', { ...base, batch: 'B-0900' })).status).toBe(409);
    expect((await post('admin', '/api/flujo/ordenes', { ...base, batch: 'B-0901', id_receta: 9999 })).status).toBe(422);
    expect((await post('admin', '/api/flujo/ordenes', { ...base, batch: 'B-0901', cantidad: 0 })).status).toBe(422);
  });

  it('una medición dentro de tolerancia no detiene la línea', async () => {
    expect((await captura('F-1', 'B-0900', 14)).status).toBe(201);
    const d = (await get('operador', '/api/flujo/batches/B-0900')).body;
    expect(d.flujo.etapa).toBe(2);
    expect(d.lectura).toMatchObject({ angulo: 14, origen: 'MEDICION' });
    expect(d.permisos.recalibrar).toBe(false);
  });

  it('una medición fuera de tolerancia detiene la línea (etapa 3) y avisa desde la estación óptica', async () => {
    expect((await captura('F-2', 'B-0900', 239.4)).status).toBe(201);
    const d = (await get('operador', '/api/flujo/batches/B-0900')).body;
    expect(d.flujo).toMatchObject({ etapa: 3, estado: 'DETENIDA_ANGULO' });
    expect(d.flujo.motivo_detencion).toContain('239,4');
    expect(d.avisos[0]).toMatchObject({ origen: 'ESTACION_OPTICA', tipo: 'Alerta' });
    expect(d.contadores).toMatchObject({ total: 2, aprobadas: 1, rechazadas: 1, detenciones: 1 });
    expect(d.permisos.recalibrar).toBe(true);
  });

  it('con la línea ya detenida, otra medición mala se guarda pero no duplica la detención', async () => {
    expect((await captura('F-3', 'B-0900', 5)).status).toBe(201);
    const d = (await get('operador', '/api/flujo/batches/B-0900')).body;
    expect(d.contadores.detenciones).toBe(1);
    expect(d.contadores.total).toBe(3);
  });

  it('solo el operador recalibra (403 para supervisor y administrador)', async () => {
    const body = { angulo: 12, detalle: 'reajuste de guía de entrada' };
    expect((await post('supervisor', '/api/flujo/batches/B-0900/recalibrar', body)).status).toBe(403);
    expect((await post('admin', '/api/flujo/batches/B-0900/recalibrar', body)).status).toBe(403);
  });

  it('recalibrar exige ángulo dentro de tolerancia y detalle del ajuste (422)', async () => {
    const f = await post('operador', '/api/flujo/batches/B-0900/recalibrar', { angulo: 25, detalle: 'torque revisado' });
    expect(f.status).toBe(422);
    expect(f.body.error).toContain('10,0°–18,0°');
    expect((await post('operador', '/api/flujo/batches/B-0900/recalibrar', { angulo: 12, detalle: '' })).status).toBe(422);
    expect((await post('operador', '/api/flujo/batches/B-0900/recalibrar', { angulo: 12 })).status).toBe(422);
    expect((await get('operador', '/api/flujo/batches/B-0900')).body.flujo.etapa).toBe(3); // nada cambió
  });

  it('no se puede aprobar calidad ni cerrar saltándose etapas (409)', async () => {
    expect((await post('supervisor', '/api/flujo/batches/B-0900/calidad')).status).toBe(409);
    expect((await post('supervisor', '/api/flujo/batches/B-0900/cerrar')).status).toBe(409);
  });

  it('el operador recalibra: pasa a etapa 4, el dial muestra el ángulo calibrado y avisa al supervisor', async () => {
    const r = await post('operador', '/api/flujo/batches/B-0900/recalibrar', { angulo: 12, detalle: 'reajuste de guía de entrada, torque revisado' });
    expect(r.status).toBe(200);
    const d = (await get('supervisor', '/api/flujo/batches/B-0900')).body;
    expect(d.flujo).toMatchObject({ etapa: 4, estado: 'CALIDAD_PENDIENTE', motivo_detencion: null });
    expect(d.lectura).toMatchObject({ angulo: 12, origen: 'RECALIBRACION' });
    expect(d.avisos[0]).toMatchObject({ origen: 'OPERADOR', destino: 'SUPERVISOR', tipo: 'Confirmación' });
    expect(d.permisos).toMatchObject({ aprobar_calidad: true, cerrar: false, recalibrar: false });
    // No se fabrican inspecciones: el conteo sigue siendo el de las mediciones reales.
    expect(d.contadores.total).toBe(3);
    // Repetir la acción ya no es posible.
    expect((await post('operador', '/api/flujo/batches/B-0900/recalibrar', { angulo: 12, detalle: 'otra vez' })).status).toBe(409);
  });

  it('solo el supervisor aprueba y cierra; cerrar exige haber aprobado la calidad', async () => {
    expect((await post('operador', '/api/flujo/batches/B-0900/calidad')).status).toBe(403);
    expect((await post('admin', '/api/flujo/batches/B-0900/cerrar')).status).toBe(403);
    expect((await post('supervisor', '/api/flujo/batches/B-0900/cerrar')).status).toBe(409);
    expect((await post('supervisor', '/api/flujo/batches/B-0900/calidad', { comentario: 'Cumple tolerancia' })).status).toBe(200);
    expect((await get('operador', '/api/flujo/batches/B-0900')).body.flujo).toMatchObject({ etapa: 5, estado: 'CALIDAD_APROBADA' });
    expect((await post('supervisor', '/api/flujo/batches/B-0900/calidad')).status).toBe(409);
    expect((await post('supervisor', '/api/flujo/batches/B-0900/cerrar', { comentario: 'Lote conforme' })).status).toBe(200);
    const d = (await get('admin', '/api/flujo/batches/B-0900')).body;
    expect(d.flujo.estado).toBe('CERRADO');
    expect(d.batch.estado).toBe('FINALIZADO');
    expect(d.batch.fecha_fin).toBeTruthy();
    expect(d.avisos[0]).toMatchObject({ tipo: 'Cierre', origen: 'SUPERVISOR' });
    expect(d.permisos).toMatchObject({ reabrir: true, cerrar: false });
  });

  it('solo el administrador reabre un batch cerrado, con motivo', async () => {
    expect((await post('supervisor', '/api/flujo/batches/B-0900/reabrir', { motivo: 'Revisión extraordinaria' })).status).toBe(403);
    expect((await post('admin', '/api/flujo/batches/B-0900/reabrir', {})).status).toBe(422);
    expect((await post('admin', '/api/flujo/batches/B-0900/reabrir', { motivo: 'Revisión extraordinaria' })).status).toBe(200);
    const d = (await get('admin', '/api/flujo/batches/B-0900')).body;
    expect(d.flujo.etapa).toBe(4);
    expect(d.batch).toMatchObject({ estado: 'EN_PROCESO', fecha_fin: null });
    expect((await post('admin', '/api/flujo/batches/B-0900/reabrir', { motivo: 'Revisión extraordinaria' })).status).toBe(409);
  });

  it('las acciones quedan en la auditoría', async () => {
    const acciones = (await db.all<{ accion: string }>("SELECT accion FROM auditoria WHERE accion LIKE 'FLUJO_%' OR accion='ORDEN_LIBERADA'")).map((a) => a.accion);
    for (const a of ['ORDEN_LIBERADA', 'FLUJO_RECALIBRADO', 'FLUJO_CALIDAD_APROBADA', 'FLUJO_CERRADO', 'FLUJO_REABIERTO']) expect(acciones).toContain(a);
  });
});

describe('flujo de proceso: batches existentes, asignación y avisos', () => {
  it('un batch anterior al módulo se deriva de su estado y se detiene al llegar una medición mala', async () => {
    const antes = (await get('supervisor', '/api/flujo/batches/B-0412')).body;
    expect(antes.flujo).toMatchObject({ etapa: 2, estado: 'EN_PROCESO' });
    expect(await db.get('SELECT 1 FROM flujo_batch WHERE id_batch=(SELECT id_batch FROM batch WHERE codigo=?)', 'B-0412')).toBeUndefined(); // leer no escribe
    await captura('F-10', 'B-0412', 30);
    expect((await get('supervisor', '/api/flujo/batches/B-0412')).body.flujo.estado).toBe('DETENIDA_ANGULO');
  });

  it('la siembra de datos de ejemplo no deja batches detenidos', async () => {
    const n = (await db.get<{ n: number }>("SELECT COUNT(*) AS n FROM flujo_batch WHERE estado='DETENIDA_ANGULO'"))!.n;
    expect(n).toBe(1); // solo B-0412, provocado arriba (B-0900 ya salió de la etapa 3)
  });

  it('un operador no puede operar un batch asignado a otro operador', async () => {
    const id = (await db.get<{ id_batch: number }>("SELECT id_batch FROM batch WHERE codigo='B-0412'"))!.id_batch;
    const op1 = (await db.get<{ id_usuario: number }>("SELECT id_usuario FROM usuario WHERE correo='operador@aza.demo'"))!.id_usuario;
    expect((await request(app).put(`/api/batches/${id}/operador`).set(auth('supervisor')).send({ id_operador: op1 })).status).toBe(200);
    const body = { angulo: 12, detalle: 'reajuste de guía' };
    expect((await post('operador2', '/api/flujo/batches/B-0412/recalibrar', body)).status).toBe(403);
    expect((await get('operador2', '/api/flujo/batches/B-0412')).status).toBe(404);
    expect((await get('operador2', '/api/flujo/batches')).body.map((b: any) => b.codigo)).not.toContain('B-0412');
    expect((await post('operador', '/api/flujo/batches/B-0412/recalibrar', body)).status).toBe(200);
  });

  it('un batch planificado se libera desde el flujo (solo administrador)', async () => {
    const lote = (await db.get<{ id_lote: number }>("SELECT id_lote FROM lote WHERE codigo='L-101'"))!.id_lote;
    const rc = await idReceta('R-55');
    await db.run("INSERT INTO batch (id_lote,id_receta,codigo,fecha_inicio,cantidad_palanquillas,estado) VALUES (?,?,?,?,?,'PLANIFICADO')", lote, rc, 'B-0950', new Date().toISOString(), 10);
    const d = (await get('admin', '/api/flujo/batches/B-0950')).body;
    expect(d.flujo.etapa).toBe(1);
    expect(d.permisos.liberar).toBe(true);
    expect((await post('supervisor', '/api/flujo/batches/B-0950/liberar')).status).toBe(403);
    expect((await post('admin', '/api/flujo/batches/B-0950/liberar')).status).toBe(200);
    expect((await get('admin', '/api/flujo/batches/B-0950')).body.flujo).toMatchObject({ etapa: 2, estado: 'EN_PROCESO' });
    expect((await post('admin', '/api/flujo/batches/B-0950/liberar')).status).toBe(409);
  });

  it('los tres roles envían avisos; se valida destino, tipo y mensaje', async () => {
    for (const [rol, origen] of [['operador', 'OPERADOR'], ['supervisor', 'SUPERVISOR'], ['admin', 'ADMINISTRADOR']]) {
      const r = await post(rol, '/api/flujo/batches/B-0950/avisos', { destino: 'Supervisor / Operador', tipo: 'Alerta', mensaje: `aviso de ${rol}` });
      expect(r.status).toBe(201);
      const av = (await get('supervisor', '/api/flujo/batches/B-0950')).body.avisos[0];
      expect(av).toMatchObject({ origen, destino: 'SUPERVISOR / OPERADOR', tipo: 'Alerta', mensaje: `aviso de ${rol}` });
    }
    expect((await post('operador', '/api/flujo/batches/B-0950/avisos', { destino: 'Supervisor', tipo: 'Alerta', mensaje: '   ' })).status).toBe(422);
    expect((await post('operador', '/api/flujo/batches/B-0950/avisos', { destino: 'Gerencia', tipo: 'Alerta', mensaje: 'x' })).status).toBe(422);
    expect((await post('operador', '/api/flujo/batches/B-0950/avisos', { destino: 'Supervisor', tipo: 'Cierre', mensaje: 'x' })).status).toBe(422); // «Cierre» es solo del sistema
  });

  it('sin sesión 401; batch inexistente 404', async () => {
    expect((await request(app).get('/api/flujo/batches')).status).toBe(401);
    expect((await get('admin', '/api/flujo/batches/B-9999')).status).toBe(404);
  });
});
