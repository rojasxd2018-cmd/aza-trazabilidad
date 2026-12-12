/**
 * Simulador del sistema de captura (CU-09). Envia inspecciones a la API con la
 * clave de API de una fuente.
 *
 *   npm run simular -- --n 10 --intervalo 2000
 *   npm run simular -- --invalido      (envia casos que deben dar 409 y 422)
 *   npm run simular -- --batch B-0417 --fuera   (todas las mediciones al batch indicado; --fuera las manda
 *                                                fuera de tolerancia para detener la linea en el flujo en vivo)
 *
 * Variables: AZA_URL (http://localhost:3000), AZA_API_KEY (clave de la fuente).
 */
const URL_BASE = process.env.AZA_URL ?? 'http://localhost:3000';
const KEY = process.env.AZA_API_KEY ?? 'aza_demo_simulador_01_clave_de_desarrollo';
const args = process.argv.slice(2);
const val = (n: string, d: number) => (args.includes(`--${n}`) ? Number(args[args.indexOf(`--${n}`) + 1]) : d);
const n = val('n', 5);
const intervalo = val('intervalo', 1000);
const batchArg = args.includes('--batch') ? args[args.indexOf('--batch') + 1] : undefined;
const batches = batchArg ? [batchArg] : ['B-0411', 'B-0412', 'B-0413', 'B-0414', 'B-0415', 'B-0417', 'B-0418'];
const siempreFuera = args.includes('--fuera');

async function enviar(body: unknown) {
  const r = await fetch(`${URL_BASE}/api/v1/inspecciones`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-API-Key': KEY },
    body: JSON.stringify(body),
  });
  console.log(r.status, JSON.stringify(await r.json()));
  return r.status;
}

const sufijo = Date.now().toString(36).toUpperCase();

if (args.includes('--invalido')) {
  const id = `SIM-${sufijo}-OK`;
  await enviar({ id_externo: id, batch: 'B-0417', medicion_angular: 12.4 }); // 201
  await enviar({ id_externo: id, batch: 'B-0417', medicion_angular: 12.4 }); // 409 repetida
  await enviar({ id_externo: `SIM-${sufijo}-2`, batch: 'B-9999', medicion_angular: 12.4 }); // 422 batch inexistente
  await enviar({ id_externo: `SIM-${sufijo}-3`, batch: 'B-0417', medicion_angular: 400 }); // 422 rango
  await enviar({ id_externo: `SIM-${sufijo}-4`, batch: 'B-0417', medicion_angular: 'abc' }); // 422 tipo
} else {
  for (let i = 1; i <= n; i++) {
    const fuera = siempreFuera || Math.random() < 0.2;
    await enviar({
      id_externo: `SIM-${sufijo}-${String(i).padStart(3, '0')}`,
      batch: batches[Math.floor(Math.random() * batches.length)],
      medicion_angular: +(fuera ? 3 + Math.random() * 30 : 11 + Math.random() * 5).toFixed(3),
    });
    if (i < n) await new Promise((r) => setTimeout(r, intervalo));
  }
}
