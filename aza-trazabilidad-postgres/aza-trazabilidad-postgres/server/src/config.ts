import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

export interface Config {
  nodeEnv: string;
  port: number;
  jwtSecret: string;
  dbPath: string;
  /** URL de PostgreSQL (postgres://usuario:clave@host:5432/base). Si existe, se usa en vez de SQLite. */
  databaseUrl: string;
  cookieSecure: boolean;
  seedDemo: boolean;
  tz: string;
  loginRateLimit: number;
  webDist: string;
  trustProxy: string;
}

export function loadConfig(overrides: Partial<Config> = {}): Config {
  const nodeEnv = process.env.NODE_ENV ?? 'development';
  let jwtSecret = process.env.JWT_SECRET ?? '';
  if (!jwtSecret) {
    if (nodeEnv === 'production') {
      throw new Error('JWT_SECRET es obligatorio en produccion (minimo 32 caracteres).');
    }
    jwtSecret = crypto.randomBytes(32).toString('hex');
    console.warn('[aviso] JWT_SECRET no definido: se usa uno temporal (las sesiones se pierden al reiniciar).');
  }
  if (nodeEnv === 'production' && jwtSecret.length < 32) {
    throw new Error('JWT_SECRET debe tener al menos 32 caracteres.');
  }
  return {
    nodeEnv,
    port: Number(process.env.PORT ?? 3000),
    jwtSecret,
    dbPath: process.env.DB_PATH ?? path.resolve(here, '../../data/aza.db'),
    databaseUrl: process.env.DATABASE_URL ?? '',
    cookieSecure: (process.env.COOKIE_SECURE ?? 'false') === 'true',
    seedDemo: (process.env.SEED_DEMO ?? 'true') !== 'false',
    tz: process.env.TZ_REPORTES ?? 'America/Santiago',
    loginRateLimit: Number(process.env.LOGIN_RATE_LIMIT ?? 30),
    webDist: path.resolve(here, '../../web/dist'),
    // 'loopback' (Nginx en la misma maquina) o p. ej. 'uniquelocal' (Nginx en otro contenedor Docker).
    trustProxy: process.env.TRUST_PROXY ?? 'loopback',
    ...overrides,
  };
}
