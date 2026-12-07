import crypto from 'node:crypto';
import argon2 from 'argon2';
import type { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import type { Config } from './config.js';
import { envolver } from './asyncRouter.js';
import type { Db } from './db.js';

export type Rol = 'OPERADOR' | 'SUPERVISOR' | 'ADMINISTRADOR';

export interface AuthUser {
  id: number;
  rol: Rol;
  correo: string;
  nombre: string;
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser;
      fuente?: { id: number; nombre: string };
    }
  }
}

// Intentos fallidos, minutos de bloqueo y largo mínimo de clave ya no son constantes:
// se leen de la tabla `configuracion` (ver ajustes.ts) y el administrador los edita.
export const ACCESS_TTL_S = 15 * 60;
export const REFRESH_TTL_MS = 7 * 24 * 3600 * 1000;

export const nowIso = () => new Date().toISOString();
export const sha256 = (s: string) => crypto.createHash('sha256').update(s).digest('hex');
export const hashClave = (c: string) => argon2.hash(c, { type: argon2.argon2id });
export const verificarClave = (hash: string, c: string) => argon2.verify(hash, c).catch(() => false);

/** Clave temporal legible para cuentas nuevas (el usuario debe cambiarla). */
export function claveTemporal(): string {
  return crypto.randomBytes(9).toString('base64url') + 'a1';
}

export function nuevaApiKey(): string {
  return 'aza_' + crypto.randomBytes(24).toString('base64url');
}

export async function audit(
  db: Db,
  e: { id_usuario?: number | null; accion: string; tabla?: string; id_registro?: string | number; detalle?: unknown; origen?: string },
) {
  try {
    await db.run(
      'INSERT INTO auditoria (id_usuario, accion, tabla, id_registro, fecha_hora, detalle, origen) VALUES (?,?,?,?,?,?,?)',
      e.id_usuario ?? null,
      e.accion,
      e.tabla ?? null,
      e.id_registro === undefined ? null : String(e.id_registro),
      nowIso(),
      e.detalle === undefined ? null : JSON.stringify(e.detalle).slice(0, 2000),
      e.origen ?? null,
    );
  } catch (err) {
    console.error('No se pudo escribir auditoria', err);
  }
}

export function firmarAccess(cfg: Config, u: { id_usuario: number; rol: string }) {
  return jwt.sign({ sub: String(u.id_usuario), rol: u.rol }, cfg.jwtSecret, {
    expiresIn: ACCESS_TTL_S,
    algorithm: 'HS256',
  });
}

export function authenticate(db: Db, cfg: Config) {
  return envolver(async (req: Request, res: Response, next: NextFunction) => {
    const h = req.headers.authorization ?? '';
    const token = h.startsWith('Bearer ') ? h.slice(7) : '';
    const denegar = async (motivo: string) => {
      await audit(db, { accion: 'ACCESO_SIN_SESION', detalle: { ruta: req.path, motivo }, origen: req.ip });
      res.status(401).json({ error: 'Sesión no válida o vencida' });
    };
    if (!token) return await denegar('sin token');
    let payload: jwt.JwtPayload;
    try {
      payload = jwt.verify(token, cfg.jwtSecret, { algorithms: ['HS256'] }) as jwt.JwtPayload;
    } catch {
      return await denegar('token inválido');
    }
    const u = await db.get<{ id_usuario: number; correo: string; nombre: string; apellido: string; activo: number; rol: string }>(
      'SELECT u.id_usuario, u.correo, u.nombre, u.apellido, u.activo, r.nombre AS rol FROM usuario u JOIN rol r ON r.id_rol=u.id_rol WHERE u.id_usuario=?',
      Number(payload.sub),
    );
    if (!u || !u.activo) return await denegar('usuario inactivo');
    // El rol se lee siempre de la base: un cambio de rol surte efecto de inmediato.
    req.user = { id: u.id_usuario, rol: u.rol as Rol, correo: u.correo, nombre: `${u.nombre} ${u.apellido}` };
    next();
  });
}

/** Denegar por defecto: una ruta sin roles declarados no deja pasar a nadie. */
export const requireRole =
  (db: Db, ...roles: Rol[]) =>
  async (req: Request, res: Response, next: NextFunction) => {
    if (req.user && roles.includes(req.user.rol)) return next();
    await audit(db, {
      id_usuario: req.user?.id,
      accion: 'ACCESO_DENEGADO',
      detalle: { ruta: `${req.method} ${req.originalUrl.split('?')[0]}`, rol: req.user?.rol },
      origen: req.ip,
    });
    res.status(403).json({ error: 'Acceso denegado' });
  };

export function authApiKey(db: Db) {
  return envolver(async (req: Request, res: Response, next: NextFunction) => {
    const key = String(req.headers['x-api-key'] ?? '');
    if (!key) {
      await audit(db, { accion: 'API_KEY_AUSENTE', origen: req.ip });
      return res.status(401).json({ error: 'Falta la clave de API' });
    }
    const f = await db.get<{ id_fuente: number; nombre: string; activa: number }>(
      'SELECT id_fuente, nombre, activa FROM fuente_captura WHERE hash_clave = ?',
      sha256(key),
    );
    if (!f || !f.activa) {
      await audit(db, { accion: 'API_KEY_INVALIDA', origen: req.ip });
      return res.status(401).json({ error: 'Clave de API no válida' });
    }
    req.fuente = { id: f.id_fuente, nombre: f.nombre };
    next();
  });
}
