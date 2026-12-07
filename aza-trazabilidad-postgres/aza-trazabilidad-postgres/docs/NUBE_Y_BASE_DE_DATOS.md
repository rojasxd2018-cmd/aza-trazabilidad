# Nube y base de datos — hoja de ruta (ES2)

Estado real de esta entrega y qué falta, sin maquillar.

## 1. Estado actual

| Tema | Informe ES2 | Esta entrega |
|---|---|---|
| Base transaccional | Oracle (fuente de verdad) | **SQLite** con el mismo esquema (13 tablas + 7 ajustes) |
| Cargas crudas y auditoría | MongoDB | Tablas `carga_cruda` y `auditoria` en SQLite |
| Despliegue | VM Linux (AWS EC2) + Docker Compose + Nginx + TLS | `Dockerfile`, `docker-compose.yml`, `deploy/nginx.conf` **escritos pero no probados** (no hubo Docker operativo en el entorno de desarrollo) |
| Integración escritorio → plataforma | API con clave por fuente | Hecha y probada de extremo a extremo (ver README de APP-AZA) |

## 2. Dónde se enchufa la base real

Todo el acceso a datos pasa por la clase `Db` (`server/src/db.ts`) con SQL parametrizado; las rutas no concatenan SQL.
Para Oracle:

1. Instalar `oracledb` y crear `DbOracle` con la misma interfaz (`all`, `get`, `run`, `tx`).
2. **Esa interfaz hoy es síncrona** (`node:sqlite`); `oracledb` es asíncrono, así que hay que pasar `Db` a `async` y añadir `await`
   en rutas y `captura.ts`. Es el cambio mecánico más grande; conviene hacerlo con las 34 pruebas como red de seguridad.
3. Traducir el `SCHEMA` a DDL Oracle (`AUTOINCREMENT` → `GENERATED AS IDENTITY`, `TEXT` → `VARCHAR2/CLOB`, fechas ISO → `TIMESTAMP WITH TIME ZONE`,
   `INSERT ... RETURNING id`).
4. Variables previstas: `DATABASE_URL` (cadena de conexión) y cuenta de BD con **mínimo privilegio** (solo DML sobre sus tablas; el DDL lo corre un usuario de migración distinto).

Para MongoDB (`carga_cruda` y `auditoria`): crear una interfaz `DocStore` con `guardarCarga()` y `registrarAuditoria()`; los dos puntos de uso hoy son
`guardarCruda` en `captura.ts` y `audit()` en `security.ts`. Regla del informe: **si Mongo falla, la inspección se guarda igual en Oracle y la
carga cruda se reintenta** (usar una tabla/cola de pendientes, como ya hace la app de escritorio con `cola_envios`).

## 3. Despliegue en la nube (cuando se decida)

1. VM Linux con Docker y Docker Compose; abrir solo 80/443 (22 restringido por IP).
2. `cp .env.example .env` y definir `JWT_SECRET` (32+ caracteres aleatorios). Nunca en el repositorio.
3. Poner `fullchain.pem` y `privkey.pem` en `deploy/certs/` (Let's Encrypt o certificado institucional).
4. `docker compose up -d --build`. La base queda en el volumen `aza-data`; **respaldarlo**.
5. Primer acceso: con `SEED_DEMO=false` no hay usuarios; crear el primer administrador (pendiente: script de arranque; hoy se hace con `SEED_DEMO=true`
   una vez y luego se desactivan los usuarios demo desde la pantalla de usuarios, rotando la clave de la fuente `simulador-01`).
6. En cada equipo de planta: `AZA_PLATFORM_URL=https://<dominio>`, `AZA_PLATFORM_API_KEY_FILE=/ruta/clave.txt` (archivo con permisos 0600).

## 4. Seguridad de datos (resumen por actor)

| Actor | Datos que toca | Controles |
|---|---|---|
| Operador (app y web) | Resultados 24 h | PIN ≥ 6 caracteres, PBKDF2 600 000 iter., bloqueo 5 intentos/15 min, cambio obligatorio del PIN temporal; web: rol operador solo ve 24 h |
| Supervisor | Histórico, trazabilidad, observaciones | JWT 15 min + refresh rotativo HttpOnly, `requireRole` deny-by-default, 403 auditado |
| Administrador | Usuarios, recetas, lotes, auditoría | Argon2id, auditoría, no se puede dejar el sistema sin administrador (app) |
| Sistema de captura | Solo `POST /api/v1/inspecciones` | Clave de API por fuente (solo su hash en BD), HTTPS obligatorio fuera de localhost, cola local con reintentos |

## 5. Pendiente / no hecho

- Oracle y MongoDB reales (sección 2), incluida la conversión a `async`.
- Probar `docker compose` y el TLS de Nginx en una VM.
- Alertas de seguridad A09 (p. ej. aviso tras N fallos de login), anonimización de usuarios, lista blanca CORS explícita (hoy la API es del mismo origen, sin CORS abierto).
- ESLint y análisis estático en CI.
- Rotar `AZA_PLATFORM_API_KEY` periódicamente (la plataforma permite desactivar/crear fuentes).
