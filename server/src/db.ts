import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import type { DatabaseSync as DatabaseSyncType } from 'node:sqlite';

// createRequire evita que herramientas como Vitest intenten resolver "node:sqlite" como paquete.
const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');

export type Row = Record<string, any>;

type Param = string | number | null;

/**
 * Capa de datos. En esta entrega usa SQLite embebido para poder ejecutar sin
 * instalar nada; el esquema replica las 13 tablas del script Oracle + los 7
 * ajustes propuestos en la seccion 9 del informe. Las tablas `carga_cruda` y
 * `auditoria` hacen el papel de las colecciones de MongoDB.
 */
export class Db {
  raw: DatabaseSyncType;

  constructor(file: string) {
    if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
    this.raw = new DatabaseSync(file);
    this.raw.exec('PRAGMA foreign_keys = ON;');
    if (file !== ':memory:') this.raw.exec('PRAGMA journal_mode = WAL;');
    this.raw.exec(SCHEMA);
    this.migrar();
  }

  /** Migraciones idempotentes para bases creadas con versiones anteriores del esquema. */
  private migrar(): void {
    const cols = (this.raw.prepare('PRAGMA table_info(inspeccion)').all() as Row[]).map((c) => c.name);
    if (!cols.includes('operador_origen')) this.raw.exec('ALTER TABLE inspeccion ADD COLUMN operador_origen TEXT');
    if (!cols.includes('carpeta_origen')) this.raw.exec('ALTER TABLE inspeccion ADD COLUMN carpeta_origen TEXT');
  }

  all<T = Row>(sql: string, ...p: Param[]): T[] {
    return this.raw.prepare(sql).all(...p) as unknown as T[];
  }

  get<T = Row>(sql: string, ...p: Param[]): T | undefined {
    return this.raw.prepare(sql).get(...p) as unknown as T | undefined;
  }

  run(sql: string, ...p: Param[]): { changes: number; id: number } {
    const r = this.raw.prepare(sql).run(...p);
    return { changes: Number(r.changes), id: Number(r.lastInsertRowid) };
  }

  tx<T>(fn: () => T): T {
    this.raw.exec('BEGIN');
    try {
      const out = fn();
      this.raw.exec('COMMIT');
      return out;
    } catch (e) {
      this.raw.exec('ROLLBACK');
      throw e;
    }
  }

  close() {
    this.raw.close();
  }
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS rol (
  id_rol INTEGER PRIMARY KEY AUTOINCREMENT,
  nombre TEXT NOT NULL UNIQUE CHECK (nombre IN ('ADMINISTRADOR','SUPERVISOR','OPERADOR')),
  descripcion TEXT
);
CREATE TABLE IF NOT EXISTS usuario (
  id_usuario INTEGER PRIMARY KEY AUTOINCREMENT,
  id_rol INTEGER NOT NULL REFERENCES rol(id_rol),
  nombre TEXT NOT NULL,
  apellido TEXT NOT NULL,
  rut TEXT UNIQUE,
  correo TEXT NOT NULL UNIQUE,
  hash_clave TEXT NOT NULL,
  activo INTEGER NOT NULL DEFAULT 1 CHECK (activo IN (0,1)),
  debe_cambiar_clave INTEGER NOT NULL DEFAULT 0 CHECK (debe_cambiar_clave IN (0,1)),
  intentos_fallidos INTEGER NOT NULL DEFAULT 0,
  bloqueado_hasta TEXT,
  fecha_creacion TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS materialidad (
  id_materialidad INTEGER PRIMARY KEY AUTOINCREMENT,
  codigo TEXT NOT NULL UNIQUE, nombre TEXT NOT NULL, descripcion TEXT,
  activo INTEGER NOT NULL DEFAULT 1 CHECK (activo IN (0,1))
);
CREATE TABLE IF NOT EXISTS producto (
  id_producto INTEGER PRIMARY KEY AUTOINCREMENT,
  codigo TEXT NOT NULL UNIQUE, nombre TEXT NOT NULL, descripcion TEXT,
  unidad_medida TEXT NOT NULL DEFAULT 'mm',
  activo INTEGER NOT NULL DEFAULT 1 CHECK (activo IN (0,1))
);
CREATE TABLE IF NOT EXISTS receta (
  id_receta INTEGER PRIMARY KEY AUTOINCREMENT,
  id_producto INTEGER NOT NULL REFERENCES producto(id_producto),
  id_materialidad INTEGER NOT NULL REFERENCES materialidad(id_materialidad),
  codigo TEXT NOT NULL UNIQUE,
  espesor REAL NOT NULL CHECK (espesor > 0),
  unidad_espesor TEXT NOT NULL DEFAULT 'mm',
  descripcion TEXT,
  version INTEGER NOT NULL DEFAULT 1 CHECK (version > 0),
  activa INTEGER NOT NULL DEFAULT 1 CHECK (activa IN (0,1)),
  fecha_creacion TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS parametro_receta (
  id_parametro INTEGER PRIMARY KEY AUTOINCREMENT,
  id_receta INTEGER NOT NULL REFERENCES receta(id_receta),
  nombre TEXT NOT NULL,
  valor_min REAL, valor_max REAL, unidad TEXT,
  UNIQUE (id_receta, nombre)
);
CREATE TABLE IF NOT EXISTS lote (
  id_lote INTEGER PRIMARY KEY AUTOINCREMENT,
  codigo TEXT NOT NULL UNIQUE, descripcion TEXT, fecha_creacion TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS batch (
  id_batch INTEGER PRIMARY KEY AUTOINCREMENT,
  id_lote INTEGER NOT NULL REFERENCES lote(id_lote),
  id_receta INTEGER REFERENCES receta(id_receta),
  codigo TEXT NOT NULL UNIQUE,
  fecha_inicio TEXT NOT NULL,
  fecha_fin TEXT,
  cantidad_palanquillas INTEGER NOT NULL CHECK (cantidad_palanquillas > 0),
  estado TEXT NOT NULL DEFAULT 'EN_PROCESO' CHECK (estado IN ('PLANIFICADO','EN_PROCESO','FINALIZADO','CANCELADO')),
  CHECK (fecha_fin IS NULL OR fecha_fin >= fecha_inicio)
);
CREATE TABLE IF NOT EXISTS palanquilla (
  id_palanquilla INTEGER PRIMARY KEY AUTOINCREMENT,
  id_batch INTEGER NOT NULL REFERENCES batch(id_batch),
  numero INTEGER NOT NULL CHECK (numero > 0),
  codigo TEXT NOT NULL UNIQUE,
  longitud REAL CHECK (longitud > 0), ancho REAL CHECK (ancho > 0), alto REAL CHECK (alto > 0),
  estado TEXT
);
CREATE TABLE IF NOT EXISTS estado_inspeccion (
  id_estado INTEGER PRIMARY KEY AUTOINCREMENT,
  nombre TEXT NOT NULL UNIQUE CHECK (nombre IN ('PENDIENTE','EN_PROCESO','FINALIZADA','APROBADA','RECHAZADA')),
  descripcion TEXT
);
CREATE TABLE IF NOT EXISTS fuente_captura (
  id_fuente INTEGER PRIMARY KEY AUTOINCREMENT,
  nombre TEXT NOT NULL UNIQUE,
  hash_clave TEXT NOT NULL,
  activa INTEGER NOT NULL DEFAULT 1 CHECK (activa IN (0,1))
);
CREATE TABLE IF NOT EXISTS inspeccion (
  id_inspeccion INTEGER PRIMARY KEY AUTOINCREMENT,
  id_batch INTEGER NOT NULL REFERENCES batch(id_batch),
  id_usuario INTEGER REFERENCES usuario(id_usuario),
  id_estado INTEGER NOT NULL REFERENCES estado_inspeccion(id_estado),
  id_fuente INTEGER REFERENCES fuente_captura(id_fuente),
  id_externo TEXT NOT NULL UNIQUE,
  fecha_inicio TEXT NOT NULL,
  fecha_fin TEXT,
  observaciones TEXT CHECK (observaciones IS NULL OR length(observaciones) <= 1000),
  operador_origen TEXT,
  carpeta_origen TEXT,
  CHECK (fecha_fin IS NULL OR fecha_fin >= fecha_inicio)
);
CREATE TABLE IF NOT EXISTS medicion (
  id_medicion INTEGER PRIMARY KEY AUTOINCREMENT,
  id_inspeccion INTEGER NOT NULL REFERENCES inspeccion(id_inspeccion),
  medicion_angular REAL NOT NULL CHECK (medicion_angular >= 0 AND medicion_angular < 360),
  unidad TEXT NOT NULL DEFAULT 'grados',
  fecha_hora TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS resultado (
  id_resultado INTEGER PRIMARY KEY AUTOINCREMENT,
  id_inspeccion INTEGER NOT NULL UNIQUE REFERENCES inspeccion(id_inspeccion),
  resultado TEXT NOT NULL CHECK (resultado IN ('APROBADO','RECHAZADO','SIN_RECETA','PENDIENTE')),
  motivo TEXT,
  fecha_hora TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS imagen (
  id_imagen INTEGER PRIMARY KEY AUTOINCREMENT,
  id_inspeccion INTEGER NOT NULL REFERENCES inspeccion(id_inspeccion),
  nombre TEXT NOT NULL, ruta TEXT NOT NULL, fecha_hora TEXT NOT NULL,
  numero_frame INTEGER NOT NULL CHECK (numero_frame >= 0),
  fps REAL NOT NULL CHECK (fps > 0)
);
CREATE TABLE IF NOT EXISTS observacion (
  id_observacion INTEGER PRIMARY KEY AUTOINCREMENT,
  id_inspeccion INTEGER NOT NULL REFERENCES inspeccion(id_inspeccion),
  id_usuario INTEGER NOT NULL REFERENCES usuario(id_usuario),
  texto TEXT NOT NULL CHECK (length(texto) BETWEEN 1 AND 1000),
  fecha_hora TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS auditoria (
  id_auditoria INTEGER PRIMARY KEY AUTOINCREMENT,
  id_usuario INTEGER,
  accion TEXT NOT NULL, tabla TEXT, id_registro TEXT,
  fecha_hora TEXT NOT NULL, detalle TEXT, origen TEXT
);
CREATE TABLE IF NOT EXISTS carga_cruda (
  id_carga INTEGER PRIMARY KEY AUTOINCREMENT,
  id_fuente INTEGER, id_externo TEXT, recibido TEXT NOT NULL,
  payload TEXT NOT NULL, codigo_http INTEGER NOT NULL, error TEXT
);
CREATE TABLE IF NOT EXISTS refresh_token (
  id_token INTEGER PRIMARY KEY AUTOINCREMENT,
  id_usuario INTEGER NOT NULL REFERENCES usuario(id_usuario),
  hash TEXT NOT NULL UNIQUE,
  expira TEXT NOT NULL,
  revocado INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS ix_inspeccion_fecha ON inspeccion(fecha_inicio);
CREATE INDEX IF NOT EXISTS ix_inspeccion_batch ON inspeccion(id_batch);
CREATE INDEX IF NOT EXISTS ix_inspeccion_estado ON inspeccion(id_estado);
CREATE INDEX IF NOT EXISTS ix_batch_lote ON batch(id_lote);
CREATE INDEX IF NOT EXISTS ix_batch_receta ON batch(id_receta);
CREATE INDEX IF NOT EXISTS ix_medicion_insp ON medicion(id_inspeccion);
CREATE INDEX IF NOT EXISTS ix_observacion_insp ON observacion(id_inspeccion);
CREATE INDEX IF NOT EXISTS ix_auditoria_fecha ON auditoria(fecha_hora);
`;
