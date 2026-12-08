import { asyncRouter } from '../asyncRouter.js';
import { z } from 'zod';
import type { Config } from '../config.js';
import type { Db } from '../db.js';
import { AJUSTES_LIMITES, AJUSTES_PREDETERMINADOS, cargarAjustes, guardarAjustes } from '../ajustes.js';
import { audit, claveTemporal, hashClave, nowIso, nuevaApiKey, requireRole, sha256 } from '../security.js';

const ROLES = ['OPERADOR', 'SUPERVISOR', 'ADMINISTRADOR'] as const;

const rutOk = (s: string) => /^\d{1,2}\.?\d{3}\.?\d{3}-[\dkK]$/.test(s);
const usuarioSchema = z.object({
  nombre: z.string().trim().min(1).max(60),
  apellido: z.string().trim().min(1).max(60),
  rut: z.string().trim().refine(rutOk, 'RUT con formato inválido (ej. 12.345.678-5)').optional().or(z.literal('').transform(() => undefined)),
  correo: z.string().trim().toLowerCase().email().max(120),
  rol: z.enum(ROLES),
  clave_temporal: z.string().min(1).max(200).optional(),
});
const patchSchema = z.object({ rol: z.enum(ROLES).optional(), activo: z.boolean().optional() }).refine((p) => p.rol !== undefined || p.activo !== undefined, { message: 'Nada que cambiar' });
const rango = (k: keyof typeof AJUSTES_LIMITES, nombre: string) =>
  z.number({ invalid_type_error: `${nombre} debe ser un número` })
    .int(`${nombre} debe ser un número entero`)
    .min(AJUSTES_LIMITES[k][0], `${nombre}: mínimo ${AJUSTES_LIMITES[k][0]}`)
    .max(AJUSTES_LIMITES[k][1], `${nombre}: máximo ${AJUSTES_LIMITES[k][1]}`)
    .optional();
const ajustesSchema = z
  .object({
    max_intentos: rango('max_intentos', 'Intentos fallidos'),
    bloqueo_min: rango('bloqueo_min', 'Minutos de bloqueo'),
    min_clave: rango('min_clave', 'Largo mínimo de clave'),
    alerta_rechazos_seguidos: rango('alerta_rechazos_seguidos', 'Rechazos seguidos para alertar'),
    alerta_tasa_pct: rango('alerta_tasa_pct', 'Porcentaje de rechazo para alertar'),
    alerta_ventana_h: rango('alerta_ventana_h', 'Ventana de alertas (horas)'),
  })
  .strict()
  .refine((p) => Object.values(p).some((v) => v !== undefined), { message: 'Nada que cambiar' });
const fuenteSchema = z.object({ nombre: z.string().trim().min(1).max(60) });

const esUnico = (e: unknown) => /UNIQUE constraint failed/i.test(String((e as Error)?.message));

export function adminRouter(db: Db, _cfg: Config) {
  const r = asyncRouter();
  const admin = requireRole(db, 'ADMINISTRADOR');

  /* ---------------- Usuarios y roles (CU-08) ---------------- */
  r.get('/usuarios', admin, async (_req, res) => {
    res.json(
      (await db.all(
        `SELECT u.id_usuario, u.nombre, u.apellido, u.rut, u.correo, r.nombre AS rol, u.activo, u.debe_cambiar_clave, u.fecha_creacion
         FROM usuario u JOIN rol r ON r.id_rol=u.id_rol ORDER BY u.apellido, u.nombre`,
      )).map((u: any) => ({ ...u, activo: !!u.activo, debe_cambiar_clave: !!u.debe_cambiar_clave })),
    );
  });

  r.post('/usuarios', admin, async (req, res) => {
    const p = usuarioSchema.safeParse(req.body);
    if (!p.success) return res.status(422).json({ error: p.error.issues.map((i) => i.message).join('; ') });
    const d = p.data;
    const { min_clave } = await cargarAjustes(db);
    if (d.clave_temporal && d.clave_temporal.length < min_clave) {
      return res.status(422).json({ error: `La clave debe tener al menos ${min_clave} caracteres` });
    }
    const temporal = d.clave_temporal ?? claveTemporal();
    const rol = (await db.get<{ id_rol: number }>('SELECT id_rol FROM rol WHERE nombre=?', d.rol))!;
    try {
      const ins = await db.run(
        'INSERT INTO usuario (id_rol, nombre, apellido, rut, correo, hash_clave, activo, debe_cambiar_clave, fecha_creacion) VALUES (?,?,?,?,?,?,1,1,?)',
        rol.id_rol, d.nombre, d.apellido, d.rut ?? null, d.correo, await hashClave(temporal), nowIso(),
      );
      await audit(db, { id_usuario: req.user!.id, accion: 'USUARIO_CREADO', tabla: 'usuario', id_registro: ins.id, detalle: { correo: d.correo, rol: d.rol }, origen: req.ip });
      // La clave temporal se muestra una sola vez y debe cambiarse en el primer acceso.
      res.status(201).json({ id_usuario: ins.id, clave_temporal: temporal });
    } catch (e) {
      if (esUnico(e)) return res.status(409).json({ error: 'El correo o el RUT ya están registrados' });
      throw e;
    }
  });

  r.patch('/usuarios/:id', admin, async (req, res) => {
    const id = Number(req.params.id);
    const p = patchSchema.safeParse(req.body);
    if (!p.success) return res.status(422).json({ error: p.error.issues.map((i) => i.message).join('; ') });
    const u = await db.get<any>('SELECT u.*, r.nombre AS rol FROM usuario u JOIN rol r ON r.id_rol=u.id_rol WHERE u.id_usuario=?', id);
    if (!u) return res.status(404).json({ error: 'Usuario no encontrado' });
    if (id === req.user!.id && ((p.data.activo === false) || (p.data.rol && p.data.rol !== 'ADMINISTRADOR'))) {
      return res.status(409).json({ error: 'No puede desactivar ni quitarse el rol de administrador a sí mismo' });
    }
    await db.tx(async () => {
      if (p.data.rol) {
        const rol = (await db.get<{ id_rol: number }>('SELECT id_rol FROM rol WHERE nombre=?', p.data.rol))!;
        await db.run('UPDATE usuario SET id_rol=? WHERE id_usuario=?', rol.id_rol, id);
      }
      if (p.data.activo !== undefined) {
        await db.run('UPDATE usuario SET activo=? WHERE id_usuario=?', p.data.activo ? 1 : 0, id);
        if (!p.data.activo) await db.run('UPDATE refresh_token SET revocado=1 WHERE id_usuario=?', id);
      }
    });
    await audit(db, { id_usuario: req.user!.id, accion: 'USUARIO_MODIFICADO', tabla: 'usuario', id_registro: id, detalle: { de: { rol: u.rol, activo: !!u.activo }, a: p.data }, origen: req.ip });
    res.json({ ok: true });
  });

  r.post('/usuarios/:id/reset-clave', admin, async (req, res) => {
    const id = Number(req.params.id);
    if (!await db.get('SELECT 1 FROM usuario WHERE id_usuario=?', id)) return res.status(404).json({ error: 'Usuario no encontrado' });
    const temporal = claveTemporal();
    await db.run('UPDATE usuario SET hash_clave=?, debe_cambiar_clave=1, intentos_fallidos=0, bloqueado_hasta=NULL WHERE id_usuario=?', await hashClave(temporal), id);
    await db.run('UPDATE refresh_token SET revocado=1 WHERE id_usuario=?', id);
    await audit(db, { id_usuario: req.user!.id, accion: 'CLAVE_RESTABLECIDA', tabla: 'usuario', id_registro: id, origen: req.ip });
    res.json({ clave_temporal: temporal });
  });

  /* ---------------- Parámetros de seguridad (editables sin tocar el código) ---------------- */
  const respuestaAjustes = async () => {
    const ultimo = await db.get<{ actualizado: string; usuario: string | null }>(
      `SELECT c.actualizado, u.nombre || ' ' || u.apellido AS usuario
       FROM configuracion c LEFT JOIN usuario u ON u.id_usuario=c.id_usuario
       ORDER BY c.actualizado DESC LIMIT 1`,
    );
    return { valores: await cargarAjustes(db), predeterminados: AJUSTES_PREDETERMINADOS, limites: AJUSTES_LIMITES, modificado: ultimo ?? null };
  };

  r.get('/ajustes', admin, async (_req, res) => {
    res.json(await respuestaAjustes());
  });

  r.put('/ajustes', admin, async (req, res) => {
    const p = ajustesSchema.safeParse(req.body);
    if (!p.success) return res.status(422).json({ error: p.error.issues.map((i) => i.message).join('; ') });
    const antes = await cargarAjustes(db);
    await guardarAjustes(db, p.data, req.user!.id);
    await audit(db, { id_usuario: req.user!.id, accion: 'AJUSTES_MODIFICADOS', tabla: 'configuracion', detalle: { de: antes, a: p.data }, origen: req.ip });
    res.json(await respuestaAjustes());
  });

  /* ---------------- Fuentes de captura (clave de API propia) ---------------- */
  r.get('/fuentes', admin, async (_req, res) => {
    res.json(
      (await db.all(
        `SELECT f.id_fuente, f.nombre, f.activa,
                (SELECT COUNT(*) FROM inspeccion i WHERE i.id_fuente=f.id_fuente) AS inspecciones,
                (SELECT MAX(recibido) FROM carga_cruda c WHERE c.id_fuente=f.id_fuente) AS ultima_carga
         FROM fuente_captura f ORDER BY f.nombre`,
      )).map((f: any) => ({ ...f, activa: !!f.activa })),
    );
  });

  r.post('/fuentes', admin, async (req, res) => {
    const p = fuenteSchema.safeParse(req.body);
    if (!p.success) return res.status(422).json({ error: 'Nombre inválido' });
    const key = nuevaApiKey();
    try {
      const ins = await db.run('INSERT INTO fuente_captura (nombre, hash_clave, activa) VALUES (?,?,1)', p.data.nombre, sha256(key));
      await audit(db, { id_usuario: req.user!.id, accion: 'FUENTE_CREADA', tabla: 'fuente_captura', id_registro: ins.id, detalle: { nombre: p.data.nombre }, origen: req.ip });
      res.status(201).json({ id_fuente: ins.id, api_key: key }); // solo se muestra ahora; en la base queda el hash
    } catch (e) {
      if (esUnico(e)) return res.status(409).json({ error: 'Ya existe una fuente con ese nombre' });
      throw e;
    }
  });

  r.post('/fuentes/:id/rotar', admin, async (req, res) => {
    const key = nuevaApiKey();
    const ch = await db.run('UPDATE fuente_captura SET hash_clave=? WHERE id_fuente=?', sha256(key), Number(req.params.id));
    if (!ch.changes) return res.status(404).json({ error: 'Fuente no encontrada' });
    await audit(db, { id_usuario: req.user!.id, accion: 'FUENTE_CLAVE_ROTADA', tabla: 'fuente_captura', id_registro: req.params.id, origen: req.ip });
    res.json({ api_key: key });
  });

  r.patch('/fuentes/:id', admin, async (req, res) => {
    const p = z.object({ activa: z.boolean() }).safeParse(req.body);
    if (!p.success) return res.status(422).json({ error: 'Falta el campo activa' });
    const ch = await db.run('UPDATE fuente_captura SET activa=? WHERE id_fuente=?', p.data.activa ? 1 : 0, Number(req.params.id));
    if (!ch.changes) return res.status(404).json({ error: 'Fuente no encontrada' });
    await audit(db, { id_usuario: req.user!.id, accion: p.data.activa ? 'FUENTE_ACTIVADA' : 'FUENTE_DESACTIVADA', tabla: 'fuente_captura', id_registro: req.params.id, origen: req.ip });
    res.json({ ok: true });
  });

  /* ---------------- Auditoria y registro de cargas ---------------- */
  r.get('/auditoria', admin, async (req, res) => {
    const page = Math.max(1, Number(req.query.page) || 1);
    const size = 25;
    const total = (await db.get<{ n: number }>('SELECT COUNT(*) AS n FROM auditoria'))!.n;
    const items = await db.all(
      `SELECT a.id_auditoria AS id, a.fecha_hora AS fecha, a.accion, a.tabla, a.id_registro, a.detalle, a.origen,
              COALESCE(u.nombre || ' ' || u.apellido, '—') AS usuario
       FROM auditoria a LEFT JOIN usuario u ON u.id_usuario=a.id_usuario
       ORDER BY a.id_auditoria DESC LIMIT ? OFFSET ?`,
      size, (page - 1) * size,
    );
    res.json({ total, page, pageSize: size, items });
  });

  r.get('/cargas', admin, async (_req, res) => {
    res.json(
      await db.all(
        `SELECT c.id_carga AS id, c.recibido, c.id_externo, c.codigo_http, c.error, f.nombre AS fuente
         FROM carga_cruda c LEFT JOIN fuente_captura f ON f.id_fuente=c.id_fuente
         ORDER BY c.id_carga DESC LIMIT 50`,
      ),
    );
  });

  return r;
}
