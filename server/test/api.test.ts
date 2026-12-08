import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app.js';
import { loadConfig } from '../src/config.js';
import { Db } from '../src/db.js';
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
    expect(r.body.valores).toEqual({ max_intentos: 5, bloqueo_min: 15, min_clave: 10 });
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
