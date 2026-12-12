# Base de datos: PostgreSQL en AWS RDS

La plataforma usa **PostgreSQL** (servicio AWS RDS) cuando existe la variable `DATABASE_URL`; sin ella usa SQLite
embebido (pruebas automaticas y desarrollo local). Ambos motores comparten el mismo esquema y el mismo codigo.

## Decision y justificacion
- ES2 proponia Oracle + MongoDB. Se reemplazan por un unico motor (PostgreSQL) por **costo** (Oracle y MongoDB en maquina
  virtual) y para evitar la **inconsistencia entre dos motores**: la carga original (`carga_cruda`) y la auditoria
  (`auditoria`) viven en la misma base y participan de las mismas transacciones.
- PostgreSQL gestionado (RDS) aporta respaldos automaticos, acceso restringido por grupo de seguridad y conexion cifrada (TLS).

## Modelo
- 23 tablas y 10 indices: script completo en `server/sql/schema.postgres.sql` (se genera desde `server/src/db.ts`).
- Claves primarias `IDENTITY`, claves foraneas, `UNIQUE` y `CHECK` (rangos de angulo, estados, largos de texto).
- Indices: por fecha, batch y estado de inspeccion; batch por lote y receta; medicion y observacion por inspeccion; auditoria por fecha.

## Conexion
`DATABASE_URL=postgres://USUARIO:CLAVE@ENDPOINT:5432/aza?sslmode=require` (ver `.env.example`).
Al iniciar, la aplicacion crea las tablas si no existen (`CREATE TABLE IF NOT EXISTS`) y carga roles y estados.

## Limitaciones conocidas (declarar en el informe)
- La conexion va cifrada, pero no se verifica la CA de RDS (`rejectUnauthorized: false`). Mejora: cargar `global-bundle.pem` de RDS.
- `carga_cruda.payload` es TEXT (truncado a 5000 caracteres). Mejora: JSONB.
- Las pruebas automaticas usan SQLite en memoria; la ejecucion contra PostgreSQL se valida en el despliegue (pruebas manuales documentadas).
- Sin migraciones versionadas: los cambios de esquema futuros requieren una herramienta de migraciones.
