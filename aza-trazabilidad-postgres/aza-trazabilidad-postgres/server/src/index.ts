import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { Db } from './db.js';
import { DEMO_API_KEY, DEMO_CLAVE, seedBase, seedDemo } from './seed.js';

const cfg = loadConfig();
const db = await Db.open(cfg.databaseUrl || cfg.dbPath);
console.log(`[bd] motor: ${db.motor}`);
await seedBase(db);

const sembrado = cfg.seedDemo ? await seedDemo(db) : false;
if (!(await db.get('SELECT 1 FROM usuario LIMIT 1'))) {
  console.warn('[aviso] La base no tiene usuarios. Use SEED_DEMO=true o cree el primer administrador manualmente.');
}

const app = buildApp(db, cfg);
const server = app.listen(cfg.port, () => {
  console.log(`\n  AZA Trazabilidad escuchando en http://localhost:${cfg.port}`);
  if (sembrado) {
    console.log('\n  Datos de ejemplo cargados (NO son datos reales de Aceros AZA).');
    // Solo se muestran las credenciales si son las publicas de demo; las definidas en el .env no se imprimen.
    if (!process.env.SEED_CLAVE) console.log(`    Cuentas:   operador@aza.demo · supervisor@aza.demo · admin@aza.demo   Clave: ${DEMO_CLAVE}`);
    if (!process.env.SEED_API_KEY) console.log(`    API Key del simulador: ${DEMO_API_KEY}`);
  }
  console.log('');
});

const cerrar = () => server.close(() => { void db.close().then(() => process.exit(0)); });
process.on('SIGINT', cerrar);
process.on('SIGTERM', cerrar);
