import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { Db } from '../src/db.js';
import { celdaCsv, crearCsv, crearPdf } from '../src/pdf.js';
import { DEMO_API_KEY, DEMO_CLAVE, seedBase, seedDemo } from '../src/seed.js';

let app: ReturnType<typeof buildApp>;
let db: Db;
const tokens: Record<string, string> = {};

async function login(correo: string, clave = DEMO_CLAVE) {
  return request(app).post('/auth/login').send({ correo, clave });
}

beforeAll(async () => {
  db = await Db.open(':memory:');
  await seedBase(db);
  await seedDemo(db);
  app = buildApp(db, loadConfig({ jwtSecret: 'x'.repeat(40), loginRateLimit: 1000 }));
  for (const rol of ['operador', 'supervisor', 'admin']) {
    const r = await login(`${rol}@aza.demo`);
    expect(r.status).toBe(200);
    tokens[rol] = r.body.accessToken;
  }
}, 60_000);

const auth = (rol: string) => ({ Authorization: `Bearer ${tokens[rol]}` });

describe('captura (API de carga, CU-09)', () => {
  const post = (body: unknown, key = DEMO_API_KEY) => request(app).post('/api/v1/inspecciones').set('X-API-Key', key).send(body as object);

  it('201 al guardar una inspeccion valida y calcula el resultado con la tolerancia', async () => {
    const ok = await post({ id_externo: 'T-1', batch: 'B-0411', medicion_angular: 12 });
    expect(ok.status).toBe(201);
    expect(ok.body.resultado).toBe('APROBADO');
    const mal = await post({ id_externo: 'T-2', batch: 'B-0411', medicion_angular: 30 });
    expect(mal.status).toBe(201);
    expect(mal.body.resultado).toBe('RECHAZADO');
  });

  it('SIN_RECETA cuando el batch no tiene receta', async () => {
    const r = await post({ id_externo: 'T-3', batch: 'B-0420', medicion_angular: 10 });
    expect(r.status).toBe(201);
    expect(r.body.resultado).toBe('SIN_RECETA');
  });

  it('409 si el id_externo ya existe', async () => {
    await post({ id_externo: 'T-4', batch: 'B-0411', medicion_angular: 12 });
    const r = await post({ id_externo: 'T-4', batch: 'B-0411', medicion_angular: 12 });
    expect(r.status).toBe(409);
  });

  it.each([
    ['batch inexistente', { id_externo: 'T-5', batch: 'B-9999', medicion_angular: 12 }],
    ['angulo 400', { id_externo: 'T-6', batch: 'B-0411', medicion_angular: 400 }],
    ['angulo 360 (limite superior excluido)', { id_externo: 'T-7', batch: 'B-0411', medicion_angular: 360 }],
    ['angulo negativo', { id_externo: 'T-8', batch: 'B-0411', medicion_angular: -1 }],
    ['angulo como texto', { id_externo: 'T-9', batch: 'B-0411', medicion_angular: 'abc' }],
    ['campo desconocido', { id_externo: 'T-10', batch: 'B-0411', medicion_angular: 5, extra: 1 }],
    ['sin id_externo', { batch: 'B-0411', medicion_angular: 5 }],
  ])('422: %s', async (_n, body) => {
    const r = await post(body);
    expect(r.status).toBe(422);
  });

  it('conserva la carga original de las rechazadas en carga_cruda', async () => {
    const n = (await db.get<{ n: number }>("SELECT COUNT(*) AS n FROM carga_cruda WHERE codigo_http=422"))!.n;
    expect(n).toBeGreaterThanOrEqual(7);
    expect(await db.get("SELECT 1 FROM inspeccion WHERE id_externo='T-5'")).toBeUndefined();
  });

  it('401 con clave de API ausente, invalida o desactivada', async () => {
    expect((await request(app).post('/api/v1/inspecciones').send({})).status).toBe(401);
    expect((await post({}, 'clave-falsa')).status).toBe(401);
    await db.run("UPDATE fuente_captura SET activa=0 WHERE nombre='simulador-01'");
    expect((await post({ id_externo: 'T-11', batch: 'B-0411', medicion_angular: 5 })).status).toBe(401);
    await db.run("UPDATE fuente_captura SET activa=1 WHERE nombre='simulador-01'");
  });

  it('la clave de API no sirve para leer datos', async () => {
    const r = await request(app).get('/api/inspecciones/recientes').set('X-API-Key', DEMO_API_KEY);
    expect(r.status).toBe(401);
  });
});

describe('autenticacion y autorizacion (matriz de la seccion 11)', () => {
  it('401 sin token y 401 con token falso', async () => {
    expect((await request(app).get('/api/inspecciones')).status).toBe(401);
    expect((await request(app).get('/api/inspecciones').set('Authorization', 'Bearer abc')).status).toBe(401);
  });

  it('el operador ve resultados recientes pero no historico, trazabilidad, dashboard ni administracion', async () => {
    expect((await request(app).get('/api/inspecciones/recientes').set(auth('operador'))).status).toBe(200);
    for (const ruta of ['/api/inspecciones', '/api/inspecciones/1', '/api/dashboard', '/api/recetas', '/api/lotes', '/api/batches', '/api/usuarios', '/api/auditoria', '/api/fuentes']) {
      expect((await request(app).get(ruta).set(auth('operador'))).status, ruta).toBe(403);
    }
    const obs = await request(app).post('/api/inspecciones/1/observaciones').set(auth('operador')).send({ texto: 'x' });
    expect(obs.status).toBe(403);
  });

  it('el 403 queda en la auditoria', async () => {
    expect(await db.get("SELECT 1 FROM auditoria WHERE accion='ACCESO_DENEGADO'")).toBeTruthy();
  });

  it('el supervisor ve historico, trazabilidad y dashboard; recetas solo lectura; sin usuarios', async () => {
    expect((await request(app).get('/api/inspecciones').set(auth('supervisor'))).status).toBe(200);
    expect((await request(app).get('/api/inspecciones/1').set(auth('supervisor'))).status).toBe(200);
    expect((await request(app).get('/api/dashboard').set(auth('supervisor'))).status).toBe(200);
    expect((await request(app).get('/api/recetas').set(auth('supervisor'))).status).toBe(200);
    expect((await request(app).post('/api/recetas').set(auth('supervisor')).send({})).status).toBe(403);
    expect((await request(app).post('/api/lotes').set(auth('supervisor')).send({ codigo: 'L-X' })).status).toBe(403);
    expect((await request(app).get('/api/usuarios').set(auth('supervisor'))).status).toBe(403);
  });

  it('el administrador accede a todo', async () => {
    for (const ruta of ['/api/inspecciones', '/api/dashboard', '/api/recetas', '/api/lotes', '/api/batches', '/api/usuarios', '/api/auditoria', '/api/fuentes']) {
      expect((await request(app).get(ruta).set(auth('admin'))).status, ruta).toBe(200);
    }
  });

  it('cuenta bloqueada tras 5 intentos fallidos y mensaje igual para correo o clave erronea', async () => {
    const a = await login('supervisor@aza.demo', 'incorrecta-1');
    const b = await login('noexiste@aza.demo', 'incorrecta-1');
    expect(a.status).toBe(401);
    expect(a.body).toEqual(b.body);
    for (let i = 0; i < 4; i++) await login('reemplazo-bloq@aza.demo', 'mala'); // correo inexistente: no bloquea
    // usuario real: 5 fallos seguidos
    await db.run("UPDATE usuario SET intentos_fallidos=0 WHERE correo='supervisor@aza.demo'");
    for (let i = 0; i < 5; i++) await login('supervisor@aza.demo', 'incorrecta');
    const bloqueado = await login('supervisor@aza.demo'); // incluso con la clave correcta
    expect(bloqueado.status).toBe(429);
    await db.run("UPDATE usuario SET bloqueado_hasta=NULL, intentos_fallidos=0 WHERE correo='supervisor@aza.demo'");
    expect((await login('supervisor@aza.demo')).status).toBe(200);
  });

  it('usuario desactivado no inicia sesion ni usa un token anterior', async () => {
    expect((await login('reemplazo@aza.demo')).status).toBe(401);
    const adm = (await db.get<{ id_usuario: number }>("SELECT id_usuario FROM usuario WHERE correo='operador@aza.demo'"))!;
    const tmp = await login('operador@aza.demo');
    await db.run('UPDATE usuario SET activo=0 WHERE id_usuario=?', adm.id_usuario);
    expect((await request(app).get('/api/inspecciones/recientes').set({ Authorization: `Bearer ${tmp.body.accessToken}` })).status).toBe(401);
    await db.run('UPDATE usuario SET activo=1 WHERE id_usuario=?', adm.id_usuario);
  });
});

describe('refresh token rotativo', () => {
  it('rota en cada uso y detecta reutilizacion', async () => {
    const l = await login('admin@aza.demo');
    const c1 = (l.headers['set-cookie'] as unknown as string[]).find((c) => c.startsWith('refresh='))!;
    expect(c1).toMatch(/HttpOnly/i);
    expect(c1).toMatch(/SameSite=Strict/i);
    const r1 = await request(app).post('/auth/refresh').set('Cookie', c1.split(';')[0]);
    expect(r1.status).toBe(200);
    const c2 = (r1.headers['set-cookie'] as unknown as string[]).find((c) => c.startsWith('refresh='))!;
    // El token viejo ya no sirve y su reutilizacion invalida tambien el nuevo.
    expect((await request(app).post('/auth/refresh').set('Cookie', c1.split(';')[0])).status).toBe(401);
    expect((await request(app).post('/auth/refresh').set('Cookie', c2.split(';')[0])).status).toBe(401);
  });

  it('logout invalida el token de renovacion', async () => {
    const l = await login('admin@aza.demo');
    const c = (l.headers['set-cookie'] as unknown as string[]).find((x) => x.startsWith('refresh='))!.split(';')[0];
    await request(app).post('/auth/logout').set('Cookie', c);
    expect((await request(app).post('/auth/refresh').set('Cookie', c)).status).toBe(401);
  });
});

describe('consulta y trazabilidad', () => {
  it('historico filtra por estado y pagina', async () => {
    const r = await request(app).get('/api/inspecciones?estado=RECHAZADO&pageSize=5').set(auth('supervisor'));
    expect(r.status).toBe(200);
    expect(r.body.items.length).toBeLessThanOrEqual(5);
    expect(r.body.items.every((i: any) => i.estado === 'RECHAZADO')).toBe(true);
    expect((await request(app).get('/api/inspecciones?estado=XX').set(auth('supervisor'))).status).toBe(422);
  });

  it('trazabilidad completa: receta, tolerancia, lote, batch y observaciones', async () => {
    const lista = await request(app).get('/api/inspecciones?pageSize=5').set(auth('supervisor'));
    const id = lista.body.items.find((i: any) => i.receta)?.id;
    const d = await request(app).get(`/api/inspecciones/${id}`).set(auth('supervisor'));
    expect(d.body).toMatchObject({ id });
    expect(d.body.tolerancia).toBeTruthy();
    expect(d.body.lote).toMatch(/^L-/);
    expect(d.body.batch).toMatch(/^B-/);
    const o = await request(app).post(`/api/inspecciones/${id}/observaciones`).set(auth('supervisor')).send({ texto: 'Revisado' });
    expect(o.status).toBe(201);
    const d2 = await request(app).get(`/api/inspecciones/${id}`).set(auth('admin'));
    expect(d2.body.observaciones[0].texto).toBe('Revisado');
    expect((await request(app).post(`/api/inspecciones/${id}/observaciones`).set(auth('supervisor')).send({ texto: '  ' })).status).toBe(422);
  });

  it('recientes: solo ultimas 24 horas', async () => {
    const r = await request(app).get('/api/inspecciones/recientes').set(auth('operador'));
    const limite = Date.now() - 24 * 3600 * 1000;
    expect(r.body.items.every((i: any) => new Date(i.fecha).getTime() >= limite)).toBe(true);
  });

  it('dashboard coherente: total = aprobadas + rechazadas + sin receta', async () => {
    const d = (await request(app).get('/api/dashboard?periodo=30d').set(auth('supervisor'))).body;
    expect(d.total).toBe(d.aprobadas + d.rechazadas + d.sin_receta);
    expect(d.por_dia.reduce((s: number, x: any) => s + x.aprobadas + x.rechazadas + x.sin_receta, 0)).toBe(d.total);
  });
});

describe('administracion', () => {
  it('receta: valida minimo < maximo, codigo unico y no se borra si tiene batches', async () => {
    const cat = (await request(app).get('/api/catalogos').set(auth('admin'))).body;
    const base = { codigo: 'R-99', descripcion: 'Prueba', id_producto: cat.productos[0].id_producto, id_materialidad: cat.materialidades[0].id_materialidad, espesor: 5, unidad_espesor: 'mm', tolerancia_min: 10, tolerancia_max: 20, parametros: [] };
    expect((await request(app).post('/api/recetas').set(auth('admin')).send({ ...base, tolerancia_min: 20, tolerancia_max: 10 })).status).toBe(422);
    expect((await request(app).post('/api/recetas').set(auth('admin')).send(base)).status).toBe(201);
    expect((await request(app).post('/api/recetas').set(auth('admin')).send(base)).status).toBe(409);
    const r55 = (await request(app).get('/api/recetas').set(auth('admin'))).body.find((x: any) => x.codigo === 'R-55');
    expect((await request(app).delete(`/api/recetas/${r55.id_receta}`).set(auth('admin'))).status).toBe(409);
    expect((await request(app).patch(`/api/recetas/${r55.id_receta}/activa`).set(auth('admin')).send({ activa: false })).status).toBe(200);
    await request(app).patch(`/api/recetas/${r55.id_receta}/activa`).set(auth('admin')).send({ activa: true });
  });

  it('lotes y batches: codigos unicos', async () => {
    expect((await request(app).post('/api/lotes').set(auth('admin')).send({ codigo: 'L-101' })).status).toBe(409);
    const lote = await request(app).post('/api/lotes').set(auth('admin')).send({ codigo: 'L-200', descripcion: 'x' });
    expect(lote.status).toBe(201);
    const b = { codigo: 'B-0900', id_lote: lote.body.id_lote, id_receta: null, cantidad_palanquillas: 10, estado: 'PLANIFICADO' };
    expect((await request(app).post('/api/batches').set(auth('admin')).send(b)).status).toBe(201);
    expect((await request(app).post('/api/batches').set(auth('admin')).send(b)).status).toBe(409);
    expect((await request(app).post('/api/batches').set(auth('admin')).send({ ...b, codigo: 'B-0901', cantidad_palanquillas: 0 })).status).toBe(422);
  });

  it('usuarios: crea con clave temporal, que debe cambiarse; cambio de rol se audita', async () => {
    const c = await request(app).post('/api/usuarios').set(auth('admin')).send({ nombre: 'Ana', apellido: 'Pérez', correo: 'ana@aza.demo', rol: 'OPERADOR' });
    expect(c.status).toBe(201);
    const l = await login('ana@aza.demo', c.body.clave_temporal);
    expect(l.body.usuario.debe_cambiar_clave).toBe(true);
    const tk = { Authorization: `Bearer ${l.body.accessToken}` };
    expect((await request(app).post('/auth/cambiar-clave').set(tk).send({ clave_actual: c.body.clave_temporal, clave_nueva: 'corta' })).status).toBe(422);
    expect((await request(app).post('/auth/cambiar-clave').set(tk).send({ clave_actual: c.body.clave_temporal, clave_nueva: 'UnaClaveNueva2026' })).status).toBe(200);
    expect((await login('ana@aza.demo', 'UnaClaveNueva2026')).body.usuario.debe_cambiar_clave).toBe(false);
    expect((await request(app).post('/api/usuarios').set(auth('admin')).send({ nombre: 'Ana', apellido: 'Pérez', correo: 'ana@aza.demo', rol: 'OPERADOR' })).status).toBe(409);
    await request(app).patch(`/api/usuarios/${c.body.id_usuario}`).set(auth('admin')).send({ rol: 'SUPERVISOR' });
    expect(await db.get("SELECT 1 FROM auditoria WHERE accion='USUARIO_MODIFICADO'")).toBeTruthy();
  });

  it('un administrador no puede quitarse su propio acceso', async () => {
    const me = (await request(app).get('/auth/me').set(auth('admin'))).body;
    expect((await request(app).patch(`/api/usuarios/${me.id}`).set(auth('admin')).send({ activo: false })).status).toBe(409);
  });

  it('fuentes: la clave se muestra una vez y solo se guarda su hash', async () => {
    const f = await request(app).post('/api/fuentes').set(auth('admin')).send({ nombre: 'linea-2' });
    expect(f.status).toBe(201);
    const fila = (await db.get<{ hash_clave: string }>("SELECT hash_clave FROM fuente_captura WHERE nombre='linea-2'"))!;
    expect(fila.hash_clave).not.toBe(f.body.api_key);
    const r = await request(app).post('/api/v1/inspecciones').set('X-API-Key', f.body.api_key).send({ id_externo: 'L2-1', batch: 'B-0412', medicion_angular: 12 });
    expect(r.status).toBe(201);
  });
});

describe('integracion con la app de escritorio (operador y carpeta de origen)', () => {
  const post = (body: unknown) => request(app).post('/api/v1/inspecciones').set('X-API-Key', DEMO_API_KEY).send(body as object);

  it('guarda operador y carpeta y los muestra en la trazabilidad', async () => {
    const r = await post({ id_externo: 'APP-1', batch: 'B-0411', medicion_angular: 12, operador: 'jperez', carpeta: 'Trigger_0001_20261105' });
    expect(r.status).toBe(201);
    const d = await request(app).get(`/api/inspecciones/${r.body.id}`).set(auth('supervisor'));
    expect(d.status).toBe(200);
    expect(d.body.operador_origen).toBe('jperez');
    expect(d.body.carpeta_origen).toBe('Trigger_0001_20261105');
  });

  it('422 si operador o carpeta exceden el largo permitido', async () => {
    expect((await post({ id_externo: 'APP-2', batch: 'B-0411', medicion_angular: 12, operador: 'x'.repeat(61) })).status).toBe(422);
  });

  it('migra una base antigua sin las columnas nuevas', async () => {
    const old = await Db.open(':memory:');
    old.raw!.exec('ALTER TABLE inspeccion DROP COLUMN operador_origen; ALTER TABLE inspeccion DROP COLUMN carpeta_origen;');
    await (old as any).migrar();
    const cols = (await old.all<any>('PRAGMA table_info(inspeccion)')).map((c) => c.name);
    expect(cols).toContain('operador_origen');
    expect(cols).toContain('carpeta_origen');
  });
});

describe('parámetros de seguridad configurables (observación del docente, ES3)', () => {
  const put = (body: unknown, rol = 'admin') => request(app).put('/api/ajustes').set(auth(rol)).send(body as object);
  const restaurar = () => put({ max_intentos: 5, bloqueo_min: 15, min_clave: 10 });

  it('solo el administrador lee y modifica los parámetros (verificado en la API, no en el menú)', async () => {
    expect((await request(app).get('/api/ajustes')).status).toBe(401);
    for (const rol of ['operador', 'supervisor']) {
      expect((await request(app).get('/api/ajustes').set(auth(rol))).status, rol).toBe(403);
      expect((await put({ max_intentos: 3 }, rol)).status, rol).toBe(403);
    }
    const r = await request(app).get('/api/ajustes').set(auth('admin'));
    expect(r.status).toBe(200);
    expect(r.body.valores).toEqual({ max_intentos: 5, bloqueo_min: 15, min_clave: 10, alerta_rechazos_seguidos: 3, alerta_tasa_pct: 30, alerta_ventana_h: 24 });
  });

  it.each([
    ['intentos en 0', { max_intentos: 0 }],
    ['intentos sobre el máximo', { max_intentos: 21 }],
    ['bloqueo en 0 minutos', { bloqueo_min: 0 }],
    ['bloqueo sobre 24 horas', { bloqueo_min: 1441 }],
    ['largo de clave bajo el mínimo seguro', { min_clave: 7 }],
    ['valor decimal', { max_intentos: 2.5 }],
    ['valor como texto', { bloqueo_min: 'diez' }],
    ['campo desconocido', { otra_cosa: 1 }],
    ['cuerpo vacío', {}],
  ])('422: %s', async (_n, body) => {
    expect((await put(body)).status).toBe(422);
  });

  it('la pantalla de ingreso consulta la política vigente sin sesión y refleja los cambios', async () => {
    const antes = await request(app).get('/auth/politica'); // pública: se usa antes de iniciar sesión
    expect(antes.status).toBe(200);
    expect(antes.body).toEqual({ max_intentos: 5, bloqueo_min: 15 });
    expect((await put({ max_intentos: 4, bloqueo_min: 7 })).status).toBe(200);
    const despues = await request(app).get('/auth/politica');
    expect(despues.body).toEqual({ max_intentos: 4, bloqueo_min: 7 });
    expect(Object.keys(despues.body)).not.toContain('min_clave');
    expect((await restaurar()).status).toBe(200);
  });

  it('el bloqueo respeta los intentos y los minutos configurados, y la cuenta se desbloquea al vencer', async () => {
    const cambio = await put({ max_intentos: 3, bloqueo_min: 1 });
    expect(cambio.status).toBe(200);
    expect(cambio.body.valores).toMatchObject({ max_intentos: 3, bloqueo_min: 1 });
    expect(await db.get("SELECT 1 FROM auditoria WHERE accion='AJUSTES_MODIFICADOS'")).toBeTruthy();

    await db.run("UPDATE usuario SET intentos_fallidos=0, bloqueado_hasta=NULL WHERE correo='supervisor@aza.demo'");
    // Con 3 intentos configurados, el segundo fallo todavía no bloquea.
    for (let i = 0; i < 2; i++) await login('supervisor@aza.demo', 'incorrecta');
    expect((await login('supervisor@aza.demo')).status).toBe(200); // clave correcta: entra y reinicia el contador
    // Tres fallos seguidos bloquean.
    for (let i = 0; i < 3; i++) await login('supervisor@aza.demo', 'incorrecta');
    const bloqueado = await login('supervisor@aza.demo');
    expect(bloqueado.status).toBe(429);
    expect(bloqueado.body.error).toMatch(/1 minuto\./);

    // El bloqueo dura 1 minuto (no 15).
    const fila = (await db.get<{ bloqueado_hasta: string }>("SELECT bloqueado_hasta FROM usuario WHERE correo='supervisor@aza.demo'"))!;
    const restante = Date.parse(fila.bloqueado_hasta) - Date.now();
    expect(restante).toBeGreaterThan(45_000);
    expect(restante).toBeLessThanOrEqual(60_000);

    // Desbloqueo efectivo: al vencer el plazo, la clave correcta vuelve a funcionar sin intervención manual.
    await db.run("UPDATE usuario SET bloqueado_hasta=? WHERE correo='supervisor@aza.demo'", new Date(Date.now() - 1000).toISOString());
    expect((await login('supervisor@aza.demo')).status).toBe(200);
    expect(await db.get("SELECT 1 FROM auditoria WHERE accion='CUENTA_BLOQUEADA'")).toBeTruthy();
    expect((await restaurar()).status).toBe(200);
  });

  it('el largo mínimo configurado se aplica al cambiar la clave y al crear usuarios', async () => {
    expect((await put({ min_clave: 14 })).status).toBe(200);
    const c = await request(app).post('/api/usuarios').set(auth('admin')).send({ nombre: 'Beto', apellido: 'Soto', correo: 'beto@aza.demo', rol: 'OPERADOR' });
    expect(c.status).toBe(201);
    const l = await login('beto@aza.demo', c.body.clave_temporal);
    const tk = { Authorization: `Bearer ${l.body.accessToken}` };
    const corta = 'Aa1' + 'x'.repeat(9); // 12 caracteres
    const justa = 'Aa1' + 'x'.repeat(11); // 14 caracteres
    const r1 = await request(app).post('/auth/cambiar-clave').set(tk).send({ clave_actual: c.body.clave_temporal, clave_nueva: corta });
    expect(r1.status).toBe(422);
    expect(r1.body.error).toMatch(/14/);
    const r2 = await request(app).post('/auth/cambiar-clave').set(tk).send({ clave_actual: c.body.clave_temporal, clave_nueva: justa });
    expect(r2.status).toBe(200);
    // Clave temporal indicada por el administrador, también validada.
    const tmpCorta = await request(app).post('/api/usuarios').set(auth('admin')).send({ nombre: 'Cami', apellido: 'Rey', correo: 'cami@aza.demo', rol: 'OPERADOR', clave_temporal: 'x'.repeat(12) });
    expect(tmpCorta.status).toBe(422);
    expect((await restaurar()).status).toBe(200);
  });
});

describe('clasificación en los límites de la tolerancia (receta R-55: 8°–16°)', () => {
  const post = (body: unknown) => request(app).post('/api/v1/inspecciones').set('X-API-Key', DEMO_API_KEY).send(body as object);

  it.each([
    ['exactamente el mínimo', 8, 'APROBADO'],
    ['exactamente el máximo', 16, 'APROBADO'],
    ['apenas bajo el mínimo', 7.999, 'RECHAZADO'],
    ['apenas sobre el máximo', 16.001, 'RECHAZADO'],
    ['en el centro', 12, 'APROBADO'],
    ['cero grados', 0, 'RECHAZADO'],
  ])('%s (%s°) → %s', async (_n, ang, esperado) => {
    const r = await post({ id_externo: `LIM-${String(ang)}`, batch: 'B-0411', medicion_angular: ang });
    expect(r.status).toBe(201);
    expect(r.body.resultado).toBe(esperado);
  });

  it('el sistema calcula el resultado: una fuente no puede aprobar una medición fuera de tolerancia', async () => {
    const r = await post({ id_externo: 'LIM-INF-1', batch: 'B-0411', medicion_angular: 30, resultado_informado: 'APROBADO' });
    expect(r.status).toBe(201);
    expect(r.body.resultado).toBe('RECHAZADO');
    expect(r.body.discrepancia).toBe(true);
    expect(r.body.motivo).toMatch(/prevalece el cálculo del sistema/);
    const bd = await db.get<{ resultado: string }>("SELECT res.resultado FROM resultado res JOIN inspeccion i ON i.id_inspeccion=res.id_inspeccion WHERE i.id_externo='LIM-INF-1'");
    expect(bd!.resultado).toBe('RECHAZADO');
  });

  it('tampoco rechaza una medición correcta aunque la fuente lo informe; si coincide no hay discrepancia', async () => {
    const a = await post({ id_externo: 'LIM-INF-2', batch: 'B-0411', medicion_angular: 12, resultado_informado: 'RECHAZADO' });
    expect(a.body.resultado).toBe('APROBADO');
    expect(a.body.discrepancia).toBe(true);
    const b = await post({ id_externo: 'LIM-INF-3', batch: 'B-0411', medicion_angular: 12, resultado_informado: 'APROBADO' });
    expect(b.body.resultado).toBe('APROBADO');
    expect(b.body.discrepancia).toBeUndefined();
  });
});

describe('operación (ES4): asignación de operadores, ranking, alertas e informes', () => {
  const post = (body: unknown) => request(app).post('/api/v1/inspecciones').set('X-API-Key', DEMO_API_KEY).send(body as object);
  const put = (url: string, body: unknown, rol = 'supervisor') => request(app).put(url).set(auth(rol)).send(body as object);
  const binario = (res: any, cb: any) => {
    const partes: Buffer[] = [];
    res.on('data', (c: Buffer) => partes.push(c));
    res.on('end', () => cb(null, Buffer.concat(partes)));
  };
  let opId = 0;
  let supId = 0;
  let b1 = 0; // batch con receta R-55 (8°–16°)
  let b2 = 0; // batch sin receta

  beforeAll(async () => {
    opId = (await db.get<{ id_usuario: number }>("SELECT id_usuario FROM usuario WHERE correo='operador@aza.demo'"))!.id_usuario;
    supId = (await db.get<{ id_usuario: number }>("SELECT id_usuario FROM usuario WHERE correo='supervisor@aza.demo'"))!.id_usuario;
    const lote = (await request(app).get('/api/lotes').set(auth('admin'))).body[0].id_lote;
    const r55 = (await request(app).get('/api/recetas').set(auth('admin'))).body.find((r: any) => r.codigo === 'R-55').id_receta;
    b1 = (await request(app).post('/api/batches').set(auth('admin')).send({ codigo: 'ASG-1', id_lote: lote, id_receta: r55, cantidad_palanquillas: 10 })).body.id_batch;
    b2 = (await request(app).post('/api/batches').set(auth('admin')).send({ codigo: 'ASG-2', id_lote: lote, id_receta: null, cantidad_palanquillas: 10 })).body.id_batch;
    expect(b1).toBeGreaterThan(0);
    expect(b2).toBeGreaterThan(0);
  });

  it('permisos verificados en la API: el operador no gestiona; sin sesión es 401', async () => {
    for (const ruta of ['/api/operadores', '/api/ranking-operadores', '/api/alertas', '/api/informes/inspecciones?formato=csv', '/api/informes/ranking?formato=csv', '/api/informes/gestion']) {
      expect((await request(app).get(ruta)).status, `${ruta} sin sesión`).toBe(401);
      expect((await request(app).get(ruta).set(auth('operador'))).status, `${ruta} operador`).toBe(403);
    }
    expect((await put(`/api/batches/${b1}/operador`, { id_operador: opId }, 'operador')).status).toBe(403);
    expect((await request(app).get('/api/mis-trabajos').set(auth('supervisor'))).status).toBe(403);
    expect((await request(app).get('/api/mis-trabajos').set(auth('admin'))).status).toBe(403);
  });

  it('el supervisor y el administrador asignan operadores; se rechazan datos inválidos', async () => {
    const lista = await request(app).get('/api/operadores').set(auth('supervisor'));
    expect(lista.status).toBe(200);
    expect(lista.body.map((o: any) => o.id)).toContain(opId);
    expect(lista.body.map((o: any) => o.nombre)).not.toContain('Operador de reemplazo'); // inactivo

    expect((await put('/api/batches/999999/operador', { id_operador: opId })).status).toBe(404);
    expect((await put(`/api/batches/${b1}/operador`, {})).status).toBe(422);
    expect((await put(`/api/batches/${b1}/operador`, { id_operador: supId })).status).toBe(422); // no es operador
    expect((await put(`/api/batches/${b1}/operador`, { id_operador: 999999 })).status).toBe(422);

    expect((await put(`/api/batches/${b1}/operador`, { id_operador: opId })).status).toBe(200);
    const igual = await put(`/api/batches/${b1}/operador`, { id_operador: opId });
    expect(igual.body.sin_cambios).toBe(true);
    const batches = await request(app).get('/api/batches').set(auth('supervisor'));
    const x = batches.body.find((b: any) => b.codigo === 'ASG-1');
    expect(x.id_operador).toBe(opId);
    expect(x.operador).toBe('Operador de turno');
    expect(await db.get("SELECT 1 FROM auditoria WHERE accion='BATCH_ASIGNADO'")).toBeTruthy();
    expect((await put(`/api/batches/${b2}/operador`, { id_operador: opId }, 'admin')).status).toBe(200); // el admin también
    expect((await put(`/api/batches/${b2}/operador`, { id_operador: null }, 'admin')).status).toBe(200);
  });

  it('cada inspección queda atribuida al operador asignado al capturarla, y reasignar no reescribe el historial', async () => {
    expect((await post({ id_externo: 'ASG-OK-1', batch: 'ASG-1', medicion_angular: 12 })).body.resultado).toBe('APROBADO');
    expect((await post({ id_externo: 'ASG-OK-2', batch: 'ASG-1', medicion_angular: 10 })).body.resultado).toBe('APROBADO');
    expect((await post({ id_externo: 'ASG-RE-1', batch: 'ASG-1', medicion_angular: 30 })).body.resultado).toBe('RECHAZADO');
    const usr = async (id: string) => (await db.get<{ id_usuario: number | null }>('SELECT id_usuario FROM inspeccion WHERE id_externo=?', id))!.id_usuario;
    expect(await usr('ASG-OK-1')).toBe(opId);
    expect(await usr('ASG-RE-1')).toBe(opId);

    // Sin operador asignado la inspección queda sin atribuir; las anteriores conservan su operador.
    expect((await put(`/api/batches/${b1}/operador`, { id_operador: null })).status).toBe(200);
    await post({ id_externo: 'ASG-SIN-1', batch: 'ASG-1', medicion_angular: 12 });
    expect(await usr('ASG-SIN-1')).toBeNull();
    expect(await usr('ASG-OK-1')).toBe(opId);
    expect(await db.get("SELECT 1 FROM auditoria WHERE accion='BATCH_DESASIGNADO'")).toBeTruthy();
    expect((await put(`/api/batches/${b1}/operador`, { id_operador: opId })).status).toBe(200);
    const vigentes = await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM asignacion_batch WHERE id_batch=? AND vigente=1', b1);
    expect(Number(vigentes!.n)).toBe(1);
  });

  it('el operador ve sus trabajos con la tolerancia y sus conteos', async () => {
    const r = await request(app).get('/api/mis-trabajos').set(auth('operador'));
    expect(r.status).toBe(200);
    const t = r.body.items.find((i: any) => i.batch === 'ASG-1');
    expect(t).toMatchObject({ receta: 'R-55', tol_min: 8, tol_max: 16, inspecciones: 4, aprobadas: 3, rechazadas: 1 });
    expect(r.body.items.map((i: any) => i.batch)).not.toContain('ASG-2'); // ya no está asignado
  });

  it('el ranking calcula la tasa de aprobación por operador sobre inspecciones evaluadas', async () => {
    expect((await request(app).get('/api/ranking-operadores?periodo=siempre').set(auth('supervisor'))).status).toBe(422);
    const r = await request(app).get('/api/ranking-operadores?periodo=24h').set(auth('supervisor'));
    expect(r.status).toBe(200);
    const op = r.body.items.find((x: any) => x.id_operador === opId);
    expect(op).toMatchObject({ operador: 'Operador de turno', inspecciones: 4, aprobadas: 3, rechazadas: 1, batches_asignados: 1, posicion: 1 });
    // 4 = las 3 capturadas con el operador asignado + 1 capturada sin operador, que se atribuye al operador vigente del batch.
    expect(op.tasa_aprobacion).toBe(75);
    const sin = r.body.items.find((x: any) => x.id_operador === null);
    expect(sin.operador).toBe('Sin operador asignado');
    expect(sin.inspecciones).toBeGreaterThan(0);
    expect(r.body.items[r.body.items.length - 1].id_operador).toBeNull(); // «sin operador» va al final
    const todo = await request(app).get('/api/ranking-operadores?periodo=todo').set(auth('admin'));
    expect(todo.status).toBe(200);
  });

  it('las alertas detectan rechazos seguidos, tasa alta, batch sin receta y sin operador; los umbrales son editables', async () => {
    await post({ id_externo: 'ASG-RE-2', batch: 'ASG-1', medicion_angular: 40 });
    await post({ id_externo: 'ASG-RE-3', batch: 'ASG-1', medicion_angular: 41 });
    await post({ id_externo: 'ASG-RE-4', batch: 'ASG-1', medicion_angular: 42 });
    await post({ id_externo: 'ASG-SR-1', batch: 'ASG-2', medicion_angular: 12 });
    const r = await request(app).get('/api/alertas').set(auth('supervisor'));
    expect(r.status).toBe(200);
    const de = (tipo: string, batch: string) => r.body.alertas.find((a: any) => a.tipo === tipo && a.batch === batch);
    expect(de('RECHAZOS_SEGUIDOS', 'ASG-1')).toMatchObject({ severidad: 'ALTA' });
    expect(de('RECHAZOS_SEGUIDOS', 'ASG-1').titulo).toMatch(/^3 rechazos seguidos/);
    expect(de('TASA_RECHAZO_ALTA', 'ASG-1')).toBeTruthy();
    expect(de('BATCH_SIN_RECETA', 'ASG-2')).toMatchObject({ severidad: 'MEDIA' });
    expect(de('BATCH_SIN_OPERADOR', 'ASG-2')).toMatchObject({ severidad: 'BAJA' });
    expect(de('BATCH_SIN_OPERADOR', 'ASG-1')).toBeUndefined(); // tiene operador asignado
    expect(r.body.altas).toBeGreaterThanOrEqual(1);
    expect(r.body.umbrales).toEqual({ rechazos_seguidos: 3, tasa_pct: 30, ventana_h: 24 });
    expect(r.body.alertas[0].severidad).toBe('ALTA'); // las de severidad alta primero

    // Subir el umbral a 4 rechazos seguidos: la alerta de racha desaparece sin tocar el código.
    expect((await put('/api/ajustes', { alerta_rechazos_seguidos: 4 }, 'admin')).status).toBe(200);
    const r2 = await request(app).get('/api/alertas').set(auth('supervisor'));
    expect(r2.body.alertas.find((a: any) => a.tipo === 'RECHAZOS_SEGUIDOS' && a.batch === 'ASG-1')).toBeUndefined();
    expect((await put('/api/ajustes', { alerta_rechazos_seguidos: 3 }, 'admin')).status).toBe(200);
  });

  it.each([
    ['rechazos seguidos bajo el mínimo', { alerta_rechazos_seguidos: 1 }],
    ['porcentaje de rechazo bajo el mínimo', { alerta_tasa_pct: 4 }],
    ['porcentaje sobre 100', { alerta_tasa_pct: 101 }],
    ['ventana sobre una semana', { alerta_ventana_h: 169 }],
  ])('422: umbral de alerta inválido (%s)', async (_n, body) => {
    expect((await put('/api/ajustes', body, 'admin')).status).toBe(422);
  });

  it('informe CSV de inspecciones: formato para Excel, filtros y registro en auditoría', async () => {
    const r = await request(app).get('/api/informes/inspecciones?formato=csv').set(auth('supervisor'));
    expect(r.status).toBe(200);
    expect(r.headers['content-type']).toMatch(/text\/csv/);
    expect(r.headers['content-disposition']).toMatch(/attachment; filename="inspecciones_\d{8}\.csv"/);
    expect(r.text.startsWith('\uFEFFFecha y hora;ID externo;Lote;Batch;Receta;Ángulo (°);Resultado;Operador;Motivo')).toBe(true);
    expect(r.text).toMatch(/ASG-OK-1;[^;]*;ASG-1;R-55;12,000;APROBADO;Operador de turno;/);
    const rech = await request(app).get('/api/informes/inspecciones?formato=csv&estado=RECHAZADO').set(auth('admin'));
    expect(rech.text).toContain('ASG-RE-1');
    expect(rech.text).not.toContain('ASG-OK-1');
    expect(await db.get("SELECT 1 FROM auditoria WHERE accion='INFORME_EXPORTADO'")).toBeTruthy();
    for (const mala of ['', '?formato=xls', '?formato=csv&estado=OTRO', '?formato=csv&desde=ayer']) {
      expect((await request(app).get(`/api/informes/inspecciones${mala}`).set(auth('supervisor'))).status, mala).toBe(422);
    }
  });

  it('informes PDF (inspecciones, ranking y gestión) y CSV de ranking', async () => {
    for (const ruta of ['/api/informes/inspecciones?formato=pdf', '/api/informes/ranking?formato=pdf&periodo=30d', '/api/informes/gestion?periodo=7d']) {
      const r = await request(app).get(ruta).set(auth('supervisor')).buffer(true).parse(binario);
      expect(r.status, ruta).toBe(200);
      expect(r.headers['content-type']).toBe('application/pdf');
      expect(r.headers['content-disposition']).toMatch(/attachment; filename="[a-z_]+_\d{8}\.pdf"/);
      expect((r.body as Buffer).subarray(0, 5).toString()).toBe('%PDF-');
      expect((r.body as Buffer).subarray(-6).toString()).toContain('%%EOF');
    }
    const csv = await request(app).get('/api/informes/ranking?formato=csv&periodo=24h').set(auth('supervisor'));
    expect(csv.status).toBe(200);
    expect(csv.text).toContain('Posición;Operador;Activo;Batches asignados;Inspecciones;Aprobadas;Rechazadas;Sin receta;Tasa de aprobación (%)');
    expect(csv.text).toMatch(/1;Operador de turno;Sí;1;7;3;4;0;42,9/);
    expect((await request(app).get('/api/informes/ranking?formato=csv&periodo=siempre').set(auth('supervisor'))).status).toBe(422);
    expect((await request(app).get('/api/informes/gestion?periodo=x').set(auth('supervisor'))).status).toBe(422);
  });

  it('el generador de CSV neutraliza fórmulas y escapa comillas y separadores', () => {
    expect(celdaCsv('=1+1')).toBe("'=1+1");
    expect(celdaCsv('@SUMA(A1)')).toBe("'@SUMA(A1)");
    expect(celdaCsv('a;b')).toBe('"a;b"');
    expect(celdaCsv('dijo "hola"')).toBe('"dijo ""hola"""');
    expect(celdaCsv('-5,3')).toBe('-5,3'); // número negativo legítimo
    expect(celdaCsv(null)).toBe('');
    expect(crearCsv(['a', 'b'], [[1, 'x']])).toBe('\uFEFFa;b\r\n1;x\r\n');
  });

  it('el generador de PDF pagina tablas largas y conserva tildes y ñ', () => {
    const filas = Array.from({ length: 200 }, (_, i) => [`Fila ${i}`, 'Ñandú ° ó']);
    const pdf = crearPdf([{ tipo: 'titulo', texto: 'Prueba' }, { tipo: 'tabla', columnas: [{ titulo: 'A', ancho: 10 }, { titulo: 'B', ancho: 12 }], filas }], 'pie').toString('latin1');
    expect(pdf.startsWith('%PDF-1.4')).toBe(true);
    expect(Number(/\/Count (\d+)/.exec(pdf)![1])).toBeGreaterThanOrEqual(3);
    expect(pdf).toContain('%%EOF');
  });
});
