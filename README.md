# AZA · Plataforma de trazabilidad de inspecciones (ES2)

Implementación del diseño del informe *ES2 — Diseño de la solución · Aceros AZA*: una plataforma web que recibe los
resultados de inspección del trefilado (API con clave por fuente), los valida, los relaciona con **receta, lote y batch**
y los muestra según el rol (operador, supervisor, administrador).

- **Backend:** Node.js + Express + TypeScript, validación con Zod, JWT de 15 min + refresh rotativo en cookie HttpOnly, Argon2id.
- **Frontend:** React + TypeScript + Vite, React Router, Recharts. Guía visual de la sección 7 (tema claro/oscuro, móvil).
- **Datos:** esquema de las 13 tablas del informe + los 7 ajustes propuestos (lotes, parámetros de receta, «sin receta», fuente de captura,
  observaciones, rango 0–360°, índices).

## Requisitos

- **Node.js 22.13 o superior** (usa `node:sqlite`, incluido en Node; no hay que instalar ninguna base de datos).

## Ejecutar (2 comandos)

```bash
npm install
npm run dev        # API en :3000 y web en http://localhost:5173
```

Producción local (una sola URL, http://localhost:3000):

```bash
npm run build
JWT_SECRET="<texto aleatorio de 32+ caracteres>" npm start
```

> En producción `JWT_SECRET` es obligatorio. Si se sirve por HTTPS, definir también `COOKIE_SECURE=true`.
> Variables disponibles en `.env.example`.

La primera vez se cargan **datos de ejemplo** (3 recetas, 4 lotes, 10 batches, 64 inspecciones; no son datos reales de Aceros AZA):

| Rol | Correo | Clave |
|---|---|---|
| Operador | `operador@aza.demo` | `AzaDemo2026!` |
| Supervisor | `supervisor@aza.demo` | `AzaDemo2026!` |
| Administrador | `admin@aza.demo` | `AzaDemo2026!` |

Clave de API del simulador (fuente `simulador-01`): `aza_demo_simulador_01_clave_de_desarrollo`.
**Antes de un uso real:** `SEED_DEMO=false`, crear el primer administrador, y desactivar o rotar la fuente de ejemplo.

> **Windows PowerShell:** si `npm` falla con «la ejecución de scripts está deshabilitada», usar `npm.cmd install` / `npm.cmd run dev`
> o, una sola vez, `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned`.

## Pantallas (sección 6 del informe)

| Pantalla | Roles | Caso de uso |
|---|---|---|
| Inicio de sesión · cambio de clave temporal | todos | CU-01 |
| Resultados recientes (últimas 24 h, se actualiza cada 10 s, muestra la tolerancia junto a la medición) | operador, supervisor, admin | CU-02 |
| Histórico con filtros (período, lote, receta, estado) y paginación | supervisor, admin | CU-03 |
| Trazabilidad (receta, tolerancia, parámetros, lote, batch, fuente) y observaciones | supervisor, admin | CU-04, CU-10 |
| Dashboard (totales, % rechazo, gráfico por día, tasa por receta) | supervisor, admin | CU-05 |
| Recetas y parámetros | admin edita · supervisor lee | CU-06 |
| Lotes y batches | admin edita · supervisor lee | CU-07 |
| Usuarios y roles · fuentes de captura · auditoría · registro de cargas | admin | CU-08 |
| Simulador de captura (`/simulador`, usa clave de API) | sistema de captura | CU-09 |
| Flujo en vivo (`/flujo`): 5 etapas, estación óptica 0°–360° y canal de avisos entre roles | operador, supervisor, admin | ver «Flujo de proceso en vivo» |

El menú cambia por rol, **pero la restricción real está en el servidor**: si un operador abre `/usuarios`, la API responde 403 y queda auditado.

## API de carga (sistema de captura)

```http
POST /api/v1/inspecciones
X-API-Key: <clave de la fuente>
Content-Type: application/json

{ "id_externo": "INS-0100", "batch": "B-0417", "medicion_angular": 12.4,
  "resultado_informado": "APROBADO",            // opcional
  "fecha_hora": "2026-10-30T15:00:00-03:00",    // opcional (por defecto, ahora)
  "imagen": { "ruta": "capturas/f1.bmp", "frame": 42, "fps": 1660 } }   // opcional
```

| Código | Significado |
|---|---|
| 201 | Guardada. Devuelve `resultado` (`APROBADO` / `RECHAZADO` / `SIN_RECETA`) y el motivo |
| 409 | `id_externo` repetido |
| 422 | Rechazada: formato inválido, medición fuera de 0 ≤ x < 360, batch inexistente o cancelado |
| 401 | Clave de API ausente, inválida o desactivada |

La carga original se conserva siempre (también las rechazadas) en el registro de cargas. Con receta, el resultado se contrasta con su tolerancia
angular; sin receta queda `SIN_RECETA`. Si la fuente informa un resultado, se respeta y el motivo anota si la tolerancia indicaría otro.

Simulador por línea de comandos:

```bash
npm run simular -- --n 10 --intervalo 2000   # 10 inspecciones, una cada 2 s
npm run simular -- --invalido                # casos que deben dar 201, 409 y 422
# AZA_URL y AZA_API_KEY para apuntar a otro servidor o fuente
```

## Autorización (matriz de la sección 11)

| Acción | Operador | Supervisor | Admin | Sistema |
|---|:-:|:-:|:-:|:-:|
| Resultados recientes | 24 h | sí | sí | — |
| Histórico, trazabilidad, dashboard, observaciones | — | sí | sí | — |
| Ver recetas, lotes, batches | — | solo lectura | sí | — |
| Crear/modificar recetas, lotes, batches, usuarios; ver auditoría | — | — | sí | — |
| Enviar inspección (API) | — | — | — | sí |

Medidas de seguridad implementadas: denegar por defecto (`requireRole`), 401/403 auditados, Argon2id, bloqueo temporal tras intentos fallidos (5 intentos y 15 min por defecto, configurables) con mensaje único,
tokens de renovación rotativos con detección de reutilización, clave temporal obligatoria de cambiar, claves de API guardadas solo como hash,
consultas con parámetros (sin SQL concatenado), límite de tamaño y de tasa, cabeceras de seguridad (Helmet).

Campos opcionales que envía la app de escritorio: `operador` (≤ 60) y `carpeta` (≤ 300) para trazabilidad; se ven en el detalle de la inspección.

## Nube y base de datos

`Dockerfile`, `docker-compose.yml` (Nginx + TLS) y CI están incluidos; **no se probaron en esta entrega**. Oracle/MongoDB tampoco están implementados:
ver `docs/NUBE_Y_BASE_DE_DATOS.md` para el camino de migración y lo pendiente.

## Pruebas

```bash
npm test      # 34 pruebas de API: carga 201/409/422, 401/403 por rol, bloqueo, refresh, trazabilidad, administración
```

## Diferencias respecto al informe (decisiones a confirmar con el equipo)

1. **Base de datos:** el informe propone Oracle + MongoDB. Para que el proyecto corra sin instalar nada, esta entrega usa **SQLite** con el mismo
   esquema; `carga_cruda` y `auditoria` hacen el papel de las colecciones de MongoDB. El acceso a datos está concentrado en `server/src/db.ts`
   y las rutas usan SQL con parámetros, de modo que migrar a Oracle (`node-oracledb`) implica adaptar esa capa y el `SCHEMA`.
2. **Inspección sin usuario:** las inspecciones cargadas por API no tienen `id_usuario` (las envía una fuente de captura, `id_fuente`).
3. **Tolerancia angular:** se guarda como el parámetro `TOLERANCIA_ANGULAR` de la receta (mín./máx.). Son valores de ejemplo: el informe indica
   que deben validarse con Aceros AZA.
4. **No incluido** (el informe lo deja como mejora futura): almacenamiento de imágenes, WebSockets, caché. Docker/Nginx: escritos, sin probar.
5. **Cámara:** el informe habla de ~1.660 fps y ~130 fotos por batch; la app `APP-AZA` captura 100 imágenes a 100 FPS. Conviene confirmar la cifra real.

## Estructura

```
server/src/   app.ts · config.ts · db.ts (esquema) · security.ts (JWT, roles, API key, auditoría) · captura.ts (validación de cargas)
              seed.ts (datos de ejemplo) · routes/{auth,inspecciones,dashboard,maestros,admin}.ts
server/test/  api.test.ts            server/scripts/simulador.ts
web/src/      App.tsx (sesión, rutas, menú por rol) · api.ts · ui.tsx · pages/*
```

## Parámetros de seguridad configurables

El número de intentos fallidos de ingreso, los minutos de bloqueo de la cuenta y el largo mínimo de las claves
**no están fijos en el código**: el administrador los modifica en la pantalla *Parámetros de seguridad*
(`/ajustes`) o con la API `GET/PUT /api/ajustes` (solo rol ADMINISTRADOR). Se guardan en la tabla `configuracion`
y cada cambio queda en la auditoría (`AJUSTES_MODIFICADOS`). Valores predeterminados: 5 intentos, 15 minutos y
10 caracteres. Rangos permitidos: 1–20 intentos, 1–1440 minutos y 8–64 caracteres. La tabla se crea sola al iniciar
la aplicación, por lo que no requiere migración en RDS.

## Operación: asignación de operadores, ranking, alertas e informes (ES4)

- **Asignación de operadores:** el supervisor o el administrador asigna un operador a cada batch en «Lotes y batches»
  (`PUT /api/batches/:id/operador`). Cada inspección queda atribuida al operador asignado al momento de capturarla y la
  reasignación no reescribe el historial (tabla `asignacion_batch`). El operador ve sus trabajos en «Mis trabajos».
- **Ranking de operadores:** tasa de aprobación por operador (aprobadas sobre evaluadas) por período, en «Ranking de operadores».
- **Alertas:** rechazos seguidos en un batch, tasa de rechazo alta, batches sin receta o sin operador y cuentas bloqueadas.
  Se calculan sobre los datos vigentes y sus umbrales (rechazos seguidos, % de rechazo y ventana en horas) los edita el
  administrador en «Parámetros de seguridad».
- **Informes:** PDF y CSV del detalle de inspecciones (respeta los filtros del histórico) y del ranking, e informe de gestión en
  PDF desde el dashboard (`/api/informes/inspecciones|ranking|gestion`). Cada exportación queda en la auditoría (`INFORME_EXPORTADO`).

## Flujo de proceso en vivo

Vista `/flujo` y rutas `/api/flujo/...` (`server/src/routes/flujo.ts`, dominio en `server/src/flujo.ts`). Cada batch recorre cinco etapas y
**cada acción solo la puede hacer su rol y solo desde la etapa que corresponde** (el servidor lo valida; la vista solo muestra los botones permitidos):

| Etapa | Qué pasa | Quién actúa | Ruta |
|---|---|---|---|
| 1 Ingeniería y orden | Se emite la orden (lote, batch, receta vigente, objetivo) y se libera a la línea; también se libera un batch `PLANIFICADO` | administrador | `POST /api/flujo/ordenes` · `POST …/batches/:codigo/liberar` |
| 2 Trefilado y cámara | La estación óptica (API de carga) mide el ángulo. Una medición **RECHAZADA** detiene la línea y publica un aviso automático | sistema de captura | `POST /api/v1/inspecciones` (gancho en `captura.ts`) |
| 3 Ajuste en línea | Con la línea detenida, el operador ingresa un ángulo **dentro de la tolerancia de la receta** y el detalle del ajuste mecánico | operador (el asignado, o cualquiera si el batch no tiene asignación) | `POST …/recalibrar` |
| 4 Control de calidad | Valida la recalibración y aprueba la calidad | supervisor | `POST …/calidad` |
| 5 Cierre y auditoría | Cierra el batch (`FINALIZADO`); el administrador puede reabrirlo con un motivo | supervisor · administrador | `POST …/cerrar` · `POST …/reabrir` |

El **canal de avisos** (`POST …/avisos`) está abierto a los tres roles, con origen, destino, tipo y hora; el destino viene preseleccionado según el rol.
Todas las transiciones quedan en la auditoría (`ORDEN_LIBERADA`, `FLUJO_RECALIBRADO`, `FLUJO_CALIDAD_APROBADA`, `FLUJO_CERRADO`, `FLUJO_REABIERTO`).

Decisiones de diseño: el estado del flujo vive en tablas nuevas (`flujo_batch`, `flujo_aviso`), sin modificar las existentes, así que
se crean solas al iniciar también en una base PostgreSQL ya en uso. Los batches anteriores a este módulo se derivan de `batch.estado`
sin escribir nada. La recalibración **no inventa inspecciones**: queda registrada como ajuste del batch y en el aviso. La tolerancia sale
siempre de la receta (no se edita en la orden). Las mediciones que llegan con la línea ya detenida se guardan, pero no duplican la detención.

Para verlo en acción: libera una orden como administrador y luego `npm run simular -- --batch B-0421 --fuera --n 1` (el batch indicado debe existir).
