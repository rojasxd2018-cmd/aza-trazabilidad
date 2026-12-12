import type { Db } from './db.js';
import { registrarInspeccion } from './captura.js';
import { hashClave, nowIso, sha256 } from './security.js';

// Por defecto son las claves publicas de demo. En un servidor real se definen SEED_CLAVE y SEED_API_KEY en el .env.
export const DEMO_CLAVE = process.env.SEED_CLAVE ?? 'AzaDemo2026!';
export const DEMO_API_KEY = process.env.SEED_API_KEY ?? 'aza_demo_simulador_01_clave_de_desarrollo';

const mulberry = (a: number) => () => {
  a |= 0; a = (a + 0x6d2b79f5) | 0;
  let t = Math.imul(a ^ (a >>> 15), 1 | a);
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
};

/** Datos maestros imprescindibles (roles y estados). Siempre se cargan. */
export async function seedBase(db: Db) {
  const roles: [string, string][] = [
    ['ADMINISTRADOR', 'Gestiona datos maestros, usuarios y auditoría'],
    ['SUPERVISOR', 'Analiza histórico, trazabilidad y dashboard'],
    ['OPERADOR', 'Consulta resultados recientes'],
  ];
  for (const [n, d] of roles) await db.run('INSERT OR IGNORE INTO rol (nombre, descripcion) VALUES (?,?)', n, d);
  for (const n of ['PENDIENTE', 'EN_PROCESO', 'FINALIZADA', 'APROBADA', 'RECHAZADA']) {
    await db.run('INSERT OR IGNORE INTO estado_inspeccion (nombre) VALUES (?)', n);
  }
}

/**
 * Datos de ejemplo (equivalentes a los del prototipo: 3 recetas, 4 lotes,
 * 10 batches, 64 inspecciones, 4 usuarios). NO son datos reales de Aceros AZA.
 */
export async function seedDemo(db: Db) {
  if (await db.get('SELECT 1 FROM usuario LIMIT 1')) return false;
  const rnd = mulberry(20261014);
  const hash = await hashClave(DEMO_CLAVE);
  const ahora = nowIso();
  const rol = async (n: string) => (await db.get<{ id_rol: number }>('SELECT id_rol FROM rol WHERE nombre=?', n))!.id_rol;

  const usuarios: [string, string, string, string, number][] = [
    ['Operador', 'de turno', 'operador@aza.demo', 'OPERADOR', 1],
    ['Supervisora', 'de calidad', 'supervisor@aza.demo', 'SUPERVISOR', 1],
    ['Administrador', 'del sistema', 'admin@aza.demo', 'ADMINISTRADOR', 1],
    ['Operador', 'de reemplazo', 'reemplazo@aza.demo', 'OPERADOR', 0],
  ];
  for (const [n, a, c, r, act] of usuarios) {
    await db.run('INSERT INTO usuario (id_rol,nombre,apellido,correo,hash_clave,activo,debe_cambiar_clave,fecha_creacion) VALUES (?,?,?,?,?,?,0,?)', await rol(r), n, a, c, hash, act, ahora);
  }

  await db.run("INSERT INTO producto (codigo,nombre,descripcion,unidad_medida) VALUES ('ALAMBRON','Alambrón','Alambrón de acero trefilado','mm')");
  const mats: [string, string][] = [['SAE1006', 'SAE 1006'], ['SAE1008', 'SAE 1008'], ['SAE1010', 'SAE 1010']];
  for (const [c, n] of mats) await db.run('INSERT INTO materialidad (codigo,nombre) VALUES (?,?)', c, n);

  type Rc = { id: number; cod: string; min: number; max: number };
  const recetas: Rc[] = [];
  const defs: [string, string, number, number, number, number, [string, number, string][]][] = [
    ['R-55', 'Alambrón 5,5 mm bajo carbono', 5.5, 1, 8, 16, [['Velocidad de trefilado', 12, 'm/s'], ['Temperatura de salida', 1050, '°C']]],
    ['R-65', 'Alambrón 6,5 mm bajo carbono', 6.5, 2, 10, 18, [['Velocidad de trefilado', 10, 'm/s']]],
    ['R-80', 'Alambrón 8,0 mm medio carbono', 8, 3, 12, 20, [['Velocidad de trefilado', 8, 'm/s'], ['Temperatura de salida', 1080, '°C']]],
  ];
  for (const [cod, desc, esp, mat, min, max, ps] of defs) {
    const r = await db.run('INSERT INTO receta (id_producto,id_materialidad,codigo,espesor,unidad_espesor,descripcion,version,activa,fecha_creacion) VALUES (1,?,?,?,?,?,1,1,?)', mat, cod, esp, 'mm', desc, ahora);
    await db.run("INSERT INTO parametro_receta (id_receta,nombre,valor_min,valor_max,unidad) VALUES (?,?,?,?,'°')", r.id, 'TOLERANCIA_ANGULAR', min, max);
    for (const [n, v, u] of ps) await db.run('INSERT INTO parametro_receta (id_receta,nombre,valor_min,valor_max,unidad) VALUES (?,?,?,?,?)', r.id, n, v, v, u);
    recetas.push({ id: r.id, cod, min, max });
  }

  const lotes: [string, string][] = [['L-101', 'Producción turno mañana'], ['L-102', 'Producción turno tarde'], ['L-103', 'Producción turno noche'], ['L-104', 'Pedido especial']];
  for (const [c, d] of lotes) await db.run('INSERT INTO lote (codigo,descripcion,fecha_creacion) VALUES (?,?,?)', c, d, ahora);

  // [codigo, lote, receta (1-3 o 0 = sin receta), palanquillas]
  const batches: [string, number, number, number][] = [
    ['B-0411', 1, 1, 36], ['B-0412', 1, 1, 40], ['B-0413', 1, 2, 32], ['B-0414', 2, 2, 44], ['B-0415', 2, 3, 28],
    ['B-0416', 2, 3, 30], ['B-0417', 3, 1, 48], ['B-0418', 3, 2, 26], ['B-0419', 4, 3, 24], ['B-0420', 4, 0, 20],
  ];
  const inicio = new Date(Date.now() - 8 * 24 * 3600 * 1000).toISOString();
  for (const [c, l, r, n] of batches) {
    await db.run('INSERT INTO batch (id_lote,id_receta,codigo,fecha_inicio,cantidad_palanquillas,estado) VALUES (?,?,?,?,?,?)', l, r ? recetas[r - 1].id : null, c, inicio, n, 'EN_PROCESO');
  }

  const f = await db.run('INSERT INTO fuente_captura (nombre, hash_clave, activa) VALUES (?,?,1)', 'simulador-01', sha256(DEMO_API_KEY));
  const fuente = { id: f.id, nombre: 'simulador-01' };

  // 64 inspecciones repartidas en los ultimos 7 dias; cada una pasa por la misma validacion que la API.
  const tiempos = Array.from({ length: 64 }, () => Date.now() - Math.floor(rnd() * 7 * 24 * 3600 * 1000)).sort((a, b) => a - b);
  for (const [k, t] of tiempos.entries()) {
    const b = batches[Math.floor(rnd() * batches.length)];
    const rc = b[2] ? recetas[b[2] - 1] : null;
    let ang: number;
    if (!rc) ang = +(5 + rnd() * 20).toFixed(3);
    else {
      const c = (rc.min + rc.max) / 2, w = (rc.max - rc.min) / 2, fuera = rnd() < 0.14;
      ang = +(fuera ? (rnd() < 0.5 ? rc.min - 1 - rnd() * 3 : rc.max + 1 + rnd() * 3) : c + (rnd() * 2 - 1) * w * 0.9).toFixed(3);
    }
    await registrarInspeccion(db, fuente, {
      id_externo: 'INS-' + String(k + 1).padStart(4, '0'),
      batch: b[0],
      medicion_angular: ang,
      fecha_hora: new Date(t).toISOString(),
    }, { flujo: false }); // datos históricos: no deben dejar batches detenidos en el flujo en vivo
  }

  const rech = await db.get<{ id_inspeccion: number; fecha_inicio: string }>(
    "SELECT i.id_inspeccion, i.fecha_inicio FROM inspeccion i JOIN resultado r ON r.id_inspeccion=i.id_inspeccion WHERE r.resultado='RECHAZADO' ORDER BY i.fecha_inicio LIMIT 1",
  );
  if (rech) {
    const sup = (await db.get<{ id_usuario: number }>("SELECT id_usuario FROM usuario WHERE correo='supervisor@aza.demo'"))!;
    await db.run('INSERT INTO observacion (id_inspeccion,id_usuario,texto,fecha_hora) VALUES (?,?,?,?)', rech.id_inspeccion, sup.id_usuario, 'Se revisó el plato circular antes del siguiente batch.', new Date(new Date(rech.fecha_inicio).getTime() + 3600_000).toISOString());
  }
  return true;
}
