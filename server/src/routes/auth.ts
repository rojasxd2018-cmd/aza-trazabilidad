import crypto from 'node:crypto';
import { asyncRouter } from '../asyncRouter.js';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import type { Config } from '../config.js';
import type { Db } from '../db.js';
import { cargarAjustes } from '../ajustes.js';
import {
  ACCESS_TTL_S,
  REFRESH_TTL_MS,
  audit,
  authenticate,
  firmarAccess,
  hashClave,
  nowIso,
  sha256,
  verificarClave,
} from '../security.js';

const loginSchema = z.object({ correo: z.string().trim().toLowerCase().email().max(120), clave: z.string().min(1).max(200) });
const cambioSchema = z.object({ clave_actual: z.string().min(1).max(200), clave_nueva: z.string().min(1, 'Ingrese la clave nueva').max(200) });

const CRED_INVALIDAS = { error: 'Credenciales inválidas' };
// Hash falso para igualar el tiempo de respuesta cuando el correo no existe.
let dummyHash: Promise<string> | null = null;

export function authRouter(db: Db, cfg: Config) {
  const r = asyncRouter();
  const limiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: cfg.loginRateLimit,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: 'Demasiadas solicitudes. Intente más tarde.' },
  });

  const cookieOpts = {
    httpOnly: true,
    secure: cfg.cookieSecure,
    sameSite: 'strict' as const,
    path: '/auth',
    maxAge: REFRESH_TTL_MS,
  };

  const emitirRefresh = async (res: import('express').Response, idUsuario: number) => {
    const token = crypto.randomBytes(48).toString('base64url');
    await db.run(
      'INSERT INTO refresh_token (id_usuario, hash, expira) VALUES (?,?,?)',
      idUsuario,
      sha256(token),
      new Date(Date.now() + REFRESH_TTL_MS).toISOString(),
    );
    res.cookie('refresh', token, cookieOpts);
  };

  const perfil = (u: any) => ({
    id: u.id_usuario,
    nombre: `${u.nombre} ${u.apellido}`,
    correo: u.correo,
    rol: u.rol,
    debe_cambiar_clave: !!u.debe_cambiar_clave,
  });

  // Política de bloqueo vigente, pública para que la pantalla de ingreso muestre los valores reales
  // (los que fija el administrador). No expone nada sensible: solo cuántos intentos y cuánto dura el bloqueo.
  r.get('/politica', limiter, async (_req, res) => {
    const { max_intentos, bloqueo_min } = await cargarAjustes(db);
    res.json({ max_intentos, bloqueo_min });
  });

  r.post('/login', limiter, async (req, res) => {
    const p = loginSchema.safeParse(req.body);
    if (!p.success) return res.status(401).json(CRED_INVALIDAS);
    const { correo, clave } = p.data;
    const u = await db.get<any>(
      'SELECT u.*, r.nombre AS rol FROM usuario u JOIN rol r ON r.id_rol=u.id_rol WHERE u.correo=?',
      correo,
    );
    if (!u) {
      dummyHash ??= hashClave('relleno-para-igualar-tiempos');
      await verificarClave(await dummyHash, clave);
      await audit(db, { accion: 'LOGIN_FALLIDO', detalle: { motivo: 'correo desconocido' }, origen: req.ip });
      return res.status(401).json(CRED_INVALIDAS);
    }
    const aj = await cargarAjustes(db);
    if (u.bloqueado_hasta && u.bloqueado_hasta > nowIso()) {
      await audit(db, { id_usuario: u.id_usuario, accion: 'LOGIN_BLOQUEADO', origen: req.ip });
      // Minutos que faltan para el desbloqueo (siempre al menos 1).
      const faltan = Math.max(1, Math.ceil((Date.parse(u.bloqueado_hasta) - Date.now()) / 60000));
      return res.status(429).json({ error: `Cuenta bloqueada por intentos fallidos. Intente nuevamente en ${faltan} ${faltan === 1 ? 'minuto' : 'minutos'}.` });
    }
    const ok = u.activo && (await verificarClave(u.hash_clave, clave));
    if (!ok) {
      const intentos = u.intentos_fallidos + 1;
      if (intentos >= aj.max_intentos) {
        await db.run('UPDATE usuario SET intentos_fallidos=0, bloqueado_hasta=? WHERE id_usuario=?', new Date(Date.now() + aj.bloqueo_min * 60000).toISOString(), u.id_usuario);
        await audit(db, { id_usuario: u.id_usuario, accion: 'CUENTA_BLOQUEADA', detalle: { minutos: aj.bloqueo_min, intentos: aj.max_intentos }, origen: req.ip });
      } else {
        await db.run('UPDATE usuario SET intentos_fallidos=? WHERE id_usuario=?', intentos, u.id_usuario);
      }
      await audit(db, { id_usuario: u.id_usuario, accion: 'LOGIN_FALLIDO', origen: req.ip });
      return res.status(401).json(CRED_INVALIDAS);
    }
    await db.run('UPDATE usuario SET intentos_fallidos=0, bloqueado_hasta=NULL WHERE id_usuario=?', u.id_usuario);
    await emitirRefresh(res, u.id_usuario);
    await audit(db, { id_usuario: u.id_usuario, accion: 'LOGIN_OK', origen: req.ip });
    res.json({ accessToken: firmarAccess(cfg, u), expiresIn: ACCESS_TTL_S, usuario: perfil(u) });
  });

  // Renovacion con rotacion: cada token de renovacion sirve una sola vez.
  r.post('/refresh', limiter, async (req, res) => {
    const token = req.cookies?.refresh as string | undefined;
    if (!token) return res.status(401).json({ error: 'Sin sesión' });
    const row = await db.get<any>('SELECT * FROM refresh_token WHERE hash=?', sha256(token));
    if (!row) {
      res.clearCookie('refresh', { path: '/auth' });
      return res.status(401).json({ error: 'Sesión no válida' });
    }
    if (row.revocado) {
      // Reutilizacion de un token ya rotado: se asume robo y se cierran todas las sesiones.
      await db.run('UPDATE refresh_token SET revocado=1 WHERE id_usuario=?', row.id_usuario);
      await audit(db, { id_usuario: row.id_usuario, accion: 'REFRESH_REUTILIZADO', origen: req.ip });
      res.clearCookie('refresh', { path: '/auth' });
      return res.status(401).json({ error: 'Sesión no válida' });
    }
    const u = await db.get<any>('SELECT u.*, r.nombre AS rol FROM usuario u JOIN rol r ON r.id_rol=u.id_rol WHERE u.id_usuario=?', row.id_usuario);
    if (row.expira < nowIso() || !u || !u.activo) {
      await db.run('UPDATE refresh_token SET revocado=1 WHERE id_token=?', row.id_token);
      res.clearCookie('refresh', { path: '/auth' });
      return res.status(401).json({ error: 'Sesión vencida' });
    }
    await db.run('UPDATE refresh_token SET revocado=1 WHERE id_token=?', row.id_token);
    await emitirRefresh(res, u.id_usuario);
    res.json({ accessToken: firmarAccess(cfg, u), expiresIn: ACCESS_TTL_S, usuario: perfil(u) });
  });

  r.post('/logout', async (req, res) => {
    const token = req.cookies?.refresh as string | undefined;
    if (token) await db.run('UPDATE refresh_token SET revocado=1 WHERE hash=?', sha256(token));
    res.clearCookie('refresh', { path: '/auth' });
    res.json({ ok: true });
  });

  r.get('/me', authenticate(db, cfg), async (req, res) => {
    const u = await db.get<any>('SELECT u.*, r.nombre AS rol FROM usuario u JOIN rol r ON r.id_rol=u.id_rol WHERE u.id_usuario=?', req.user!.id);
    res.json(perfil(u));
  });

  r.post('/cambiar-clave', authenticate(db, cfg), async (req, res) => {
    const p = cambioSchema.safeParse(req.body);
    if (!p.success) return res.status(422).json({ error: p.error.issues.map((i) => i.message).join('; ') });
    const u = await db.get<any>('SELECT * FROM usuario WHERE id_usuario=?', req.user!.id);
    if (!(await verificarClave(u.hash_clave, p.data.clave_actual))) {
      return res.status(422).json({ error: 'La clave actual no es correcta' });
    }
    const { min_clave } = await cargarAjustes(db);
    if (p.data.clave_nueva.length < min_clave) {
      return res.status(422).json({ error: `Mínimo ${min_clave} caracteres` });
    }
    if (p.data.clave_nueva === p.data.clave_actual) {
      return res.status(422).json({ error: 'La clave nueva debe ser distinta de la actual' });
    }
    await db.run('UPDATE usuario SET hash_clave=?, debe_cambiar_clave=0 WHERE id_usuario=?', await hashClave(p.data.clave_nueva), u.id_usuario);
    await db.run('UPDATE refresh_token SET revocado=1 WHERE id_usuario=?', u.id_usuario);
    await audit(db, { id_usuario: u.id_usuario, accion: 'CAMBIO_CLAVE', tabla: 'usuario', id_registro: u.id_usuario });
    res.clearCookie('refresh', { path: '/auth' });
    res.json({ ok: true, mensaje: 'Clave actualizada. Inicie sesión nuevamente.' });
  });

  return r;
}
