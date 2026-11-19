import { buildApp } from './app.js';
import { loadConfig } from './config.js';
import { Db } from './db.js';
import { DEMO_API_KEY, DEMO_CLAVE, seedBase, seedDemo } from './seed.js';

const cfg = loadConfig();
const db = new Db(cfg.dbPath);
seedBase(db);

const sembrado = cfg.seedDemo ? await seedDemo(db) : false;
if (!db.get('SELECT 1 FROM usuario LIMIT 1')) {
  console.warn('[aviso] La base no tiene usuarios. Use SEED_DEMO=true o cree el primer administrador manualmente.');
}

const app = buildApp(db, cfg);
const server = app.listen(cfg.port, () => {
  console.log(`\n  AZA Trazabilidad escuchando en http://localhost:${cfg.port}`);
  if (sembrado) {
    console.log('\n  Datos de ejemplo cargados (NO son datos reales de Aceros AZA):');
    console.log(`    Cuentas:   operador@aza.demo · supervisor@aza.demo · admin@aza.demo   Clave: ${DEMO_CLAVE}`);
    console.log(`    API Key del simulador: ${DEMO_API_KEY}`);
  }
  console.log('');
});

const cerrar = () => server.close(() => { db.close(); process.exit(0); });
process.on('SIGINT', cerrar);
process.on('SIGTERM', cerrar);
