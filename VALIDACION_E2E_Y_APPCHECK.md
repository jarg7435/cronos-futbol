# ✅ Validación E2E y App Check — Chronos Fútbol

| | |
|---|---|
| **Fecha del informe** | 2026-10-19 · **re-medido el 2026-11-18** (ver 3.2) · última fila de §3.3: 2026-12-01 (v872) · §4 actualizado el 2026-12-01 |
| **Versiones** | E2E sobre v824–v828 (18-19 oct) · App Check medido con v830 en testeo y v828 en producción · re-medición con **v853** en los dos |
| **Validado por** | José Alberto Romero García (titular), con el asistente de desarrollo |
| **Datos** | sólo **ficticios**: dos clubes de prueba y cuentas `jarg7435+e2e…@gmail.com` |
| **Reproducir** | E2E: `node scripts/semilla_e2e_testeo.js --escribir` · App Check: `node scripts/ops/evidencia_appcheck.js` |

> Responde al punto 3 de la reauditoría del 19-10: «no hay evidencia en la entrega de
> una validación end-to-end reciente». Este documento la deja fechada, dice **dónde** se
> hizo cada prueba y también **lo que no se ha cubierto**.

---

## 1. Dónde se prueba, y por qué no en producción

- **Las pruebas E2E se hicieron en TESTEO** (`cronos-futbol-test`). Es un proyecto
  Firebase **aislado desde v761**: base de datos, Auth, Functions y App Check propios. Su
  configuración se elige por el nombre del host.
- **Testeo ejecuta lo mismo que producción:**
  - el mismo código;
  - el mismo `firestore.rules`;
  - las mismas 23 Cloud Functions, incluida `syncPlazasAdultas`, desplegadas en testeo
    desde `HEAD` el 25-11 (paso P3 de `PENTEST_ALCANCE.md`, §1.4). Hasta ese día, testeo
    tenía 22 functions del 18/19-10;
  - **App Check ENFORCED** en los mismos servicios desde el 19-10.
- **En producción no se hacen pruebas con datos.** Es una norma expresa del titular
  desde el 24-09, porque una prueba escribe en datos reales de clubes.
- **En producción se verificó la configuración** (Parte 3), con lecturas `GET` y una
  sonda que se rechaza. Además se comprobó que las reglas vivas coinciden con el repo
  (`scripts/lee_reglas_vivas.js`).

---

## 2. Pruebas E2E en testeo con dos clubes ficticios (18-19 oct 2026)

### Escenario

Lo siembra `scripts/semilla_e2e_testeo.js`, con cerrojo que aborta ante cualquier URL de
producción:

- **Clubes:** `club_test_e2e_norte` y `club_test_e2e_sur`.
- **Cuentas por club:** admin, director, dos entrenadores y familia.
- **Equipos:** Alevín A en los dos clubes, con la **misma plantilla y los mismos
  códigos** (ALA01-18). Es a propósito, para que un fallo de aislamiento se notase.
- **Familias:** aprobadas y sin vincular.
- **Extras:** vídeos y estadísticas activados.

### Comprobaciones previas por API (18-10)

| Comprobación | Resultado |
|---|---|
| Inicio de sesión de las 10 cuentas | ✅ |
| Un usuario de Norte lee datos de Sur (y al revés) | ✅ **403** |
| Una familia intenta crear su propio vínculo jugador-familia | ✅ **403** (regla v824) |
| Espejos `clubs_public` creados por la Function nueva | ✅ |

### Protocolo en navegador real

Cada resultado se **verificó en la base de datos**, no sólo en pantalla.

| # | Prueba | Resultado |
|---|---|---|
| **P1** | Alta de familia **sin teclear código** → «pendiente de asignación» → el entrenador asigna el jugador desde Contactos | ✅ Norte: ALA03 · Sur: ALA05. Cada vínculo, en su club |
| **P2** | Aislamiento entre clubes con códigos idénticos | ✅ Nadie ve el jugador del otro club |
| **P3** | Informe de partido a la familia: llega el suyo y sólo el suyo | ✅ Norte recibe 1 informe (su jugador). Sur recibe 0 |
| **P4** | Invitación por Secretaría → alta → **un solo uso** | ✅ Marcada `usedAt`/`usedBy`. Al reabrir el enlace ya no sirve |
| **P5** | **Revocación** de un usuario (entrenador 2 de Sur) | ✅ Pierde el acceso. Plaza liberada |
| **P6** | **Borrado y purga** (`archiveAndDeleteCoach`) | ✅ Cuenta eliminada de Auth y de `users`. Trabajo archivado en el club |

Esta ronda destapó dos defectos, ya corregidos y en producción:

- **v826:** en la primera visita a un navegador limpio, el alta salía vacía hasta
  recibir el primer token de App Check.
- **v827:** la invitación podía no quedar marcada como usada si la sesión se cerraba
  antes de confirmarse.

### Invitaciones caducadas, usadas y manipuladas

| Caso | Cómo está cubierto |
|---|---|
| **Usada** | P4 en navegador real |
| **Caducada** | 14 días por regla y por `CRONOS_INVITE_DIAS`. Guards `test_invitacion_token_opaco`, `test_invitacion_autocarga` |
| **Enlace antiguo con datos en la URL** | caducado el 2026-10-07 (v828). Verificado en Chrome real en testeo: no rellena nada y limpia la barra |
| **Manipulada** (cambiar correo, rol o club) | las reglas sólo dejan actualizar `usedAt`/`usedBy`. Probado contra el motor real de reglas (`:test` de la Rules API) en `test_invites_rules.js` |

---

## 3. App Check en Firebase real (medido el 2026-10-19)

Salida de `node scripts/ops/evidencia_appcheck.js` (sólo `GET`):

| | Producción `cronos-futbol-app` | Testeo `cronos-futbol-test` |
|---|---|---|
| Firestore | **ENFORCED** | **ENFORCED** |
| Auth (identitytoolkit) | **ENFORCED** | **ENFORCED** |
| Proveedor | reCAPTCHA v3 · umbral 0,5 · TTL 24 h | igual |
| Sonda anónima **sin** token | **403 PERMISSION_DENIED** ✅ | **403** ✅ |
| Verificaciones (12→19 oct) | **11 984 VALID → permitidas** · 2 INVALID → **denegadas** · 0 sin token permitidas | 19 715 VALID. Las «MISSING → ALLOW» son de antes de activar ENFORCED en testeo (19-10); después, DENY |
| Tokens de depuración | **ninguno** ✅ (retirado el 19-10, ver 3.1) | ninguno ✅ |
| Dominios autorizados de Auth | **sólo** `cronos-futbol-app.web.app` y `.firebaseapp.com` ✅ (ver 3.1) | incluye `localhost` (necesario para `npm run dev`) |

**Cliente válido aceptado y cliente sin token rechazado, en producción: demostrado.**
Las Functions sensibles comprueban App Check en el propio código; sin token responden
`FAILED_PRECONDITION`. Verificado tras desplegarlas el 19-10.

### 3.1 Dos restos de desarrollo en producción

- **Token de depuración `arnes-rest-local`.** Se creó en la v634 (agosto) para los
  scripts REST que validaban consultas cuando testeo compartía la base de datos de
  producción. Desde la v761 testeo está aislado y **nada del repositorio lo usa**.
  Quien tuviera su secreto podría saltarse App Check.
- **`localhost` en los dominios autorizados de Auth de producción.** En `localhost` la
  app usa la configuración de **testeo**, así que producción no lo necesita.

**Estado: ✅ RETIRADOS el 2026-10-19, con autorización expresa del titular.**

- Se borró el token (`DELETE …/debugTokens/…`).
- Se quitó `localhost` de `authorizedDomains` (`PATCH …/config?updateMask=authorizedDomains`).
- Antes de cambiar nada se guardó una copia del estado previo.
- Medición repetida justo después (18:26 UTC):
  - tokens de depuración: **ninguno**;
  - dominios: **sólo los dos de producción**;
  - sonda sin token: **403**;
  - la app responde con normalidad.

### 3.2 Re-medición del 2026-11-18 (reauditoría del 17-11, punto P0-3)

El auditor pide repetir la sonda **después de cada despliegue** y archivarla junto a la
versión desplegada, porque la evidencia de 3.1 era del 19-10. Medido con las mismas
herramientas, sólo `GET`, sobre **v853** (commit `c86b940`) en producción y testeo,
**antes** del despliegue de la corrección de dependencias:

| | Producción `cronos-futbol-app` | Testeo `cronos-futbol-test` |
|---|---|---|
| Firestore | **ENFORCED** | **ENFORCED** |
| Auth (identitytoolkit) | **ENFORCED** | **ENFORCED** |
| Proveedor | reCAPTCHA v3 · umbral 0,5 · TTL 24 h | igual |
| Tokens de depuración | **ninguno** ✅ | ninguno ✅ |
| Dominios autorizados de Auth | sólo `.web.app` y `.firebaseapp.com` ✅ | incluye `localhost` (esperado, `npm run dev`) |
| Verificaciones (11→18 nov) | **9 124 VALID → permitidas**; ninguna sin token permitida | sin tráfico en la ventana |
| Sonda anónima **sin** token | **403 PERMISSION_DENIED** ✅ | **403** ✅ |
| `firestore.rules` vivas vs repo | **0 diferencias** (`scripts/lee_reglas_vivas.js`) | — |
| `storage.rules` vivas vs repo | **idénticas** (release del 2026-10-12) | idénticas |

### 3.3 Comprobación OBLIGATORIA tras cada despliegue a producción

Rellenar una fila por despliegue. Sin esta fila, el despliegue no se da por validado.

```
node scripts/ops/evidencia_appcheck.js          # ENFORCED ×2, 0 tokens debug, sonda 403
node scripts/lee_reglas_vivas.js firestore.rules # 0 diferencias de código
```

| Fecha | Versión · commit | Qué se desplegó | Firestore / Auth | Sonda sin token | Reglas = repo |
|---|---|---|---|---|---|
| 2026-11-18 | v853 · `c86b940` (antes de desplegar) | — (medición de partida) | ENFORCED / ENFORCED | 403 ✅ | ✅ |
| 2026-11-18 23:33 UTC | v853 · `6460a1e` (fast-xml-parser 5.12.1) · paquete `cronos-futbol_6460a1e.zip` sha256 `19dd829e…2051d2` | hosting + 22 functions | ENFORCED / ENFORCED · 0 tokens debug | 403 ✅ (1 `MISSING_UNKNOWN_ORIGIN` → DENY = la propia sonda) | ✅ Firestore 0 dif. · Storage idénticas |
| 2026-11-22 18:36 UTC (despliegue del 20-11, fila que faltaba) | v856 · `c4b61c6` (v854-v856) · paquete `cronos-futbol_c4b61c6.zip` sha256 `d1df562d…7c7d8e5e` (`package:verificar` desde cero ✅: 581 ficheros idénticos, `npm ci` + build 9/9 + lint 0 + 359/359) | hosting (backend sin cambios desde `6460a1e`: `functions/`, reglas, índices y lockfiles con 0 diferencias) | ENFORCED / ENFORCED · 0 tokens debug · dominios sólo `.web.app`/`.firebaseapp.com` | 403 ✅ · 15→22 nov: 17 232 `VALID` → ALLOW, 4 `MISSING_UNKNOWN_ORIGIN` → DENY | ✅ Firestore 0 dif. · Storage idénticas (release 12-10, prod y testeo) · hosting `index.html`/`live.html`/`sw.js` = repo por sha256 |
| 2026-11-22 22:25 UTC | v857 · `2f07ece` (consola del navegador sin datos personales) + `145edb6` (índice `slot_requests`) | **índices** (`firestore:indexes`, sin `--force`: los 2 *field overrides* son los TTL de `cronos_clips`/`vistas`, siguen ACTIVE; índice nuevo READY 22:02) + **hosting** v857. Sin cambios en reglas ni functions | ENFORCED / ENFORCED · 0 tokens debug | 403 ✅ · 15→22 nov: 17 885 `VALID` → ALLOW, 5 `MISSING_UNKNOWN_ORIGIN` → DENY | ✅ Firestore 0 dif. · 34 índices = repo · hosting `index.html`, `live.html`, `sw.js` y los 3 JS tocados = repo por sha256 (sello v857) |
| 2026-11-22 22:48 UTC | v858 · `storage.rules` con `resource == null` en la regla de crear (caso N10 del E2E de Storage: sobrescribir un clip se aceptaba) | **reglas de Storage** (`firebase deploy --only storage`), antes en testeo y probadas con el E2E real (`scripts/ops/e2e_storage_testeo.js`: N10 → 403, P1 → 200). Sin cambios en hosting, Firestore ni functions | ENFORCED / ENFORCED · 0 tokens debug | 403 ✅ | ✅ Firestore 0 dif. · **Storage vivas = repo en producción y testeo** (releases del 22-11) |
| 2026-11-22 (noche) | v859 · `platform_requests`: leer y modificar sólo SA, Dirección del club/ente (`isAdminOfClub`) y el interesado; la propia nace `pending*` | **reglas de Firestore** (`deploy:prod:rules`), antes en testeo: prueba real 16/16 (6 agujeros → 403, 4 controles, 6 flujos legítimos → 200) y guard `test_platform_requests_rules` 26/26 (rojo 19/26 contra la anterior). `verify` 360/360. Los 3 `club_admin` y el ente de producción tienen sus claims (`role` + `clubId`) | ENFORCED / ENFORCED · 0 tokens debug | 403 ✅ | ✅ Firestore 0 dif. tras el despliegue |
| 2026-11-22 23:56 UTC | v860 · `32cd2ae` · compartir clips con familias exige `clubs/{id}.plazasAdultas` (N5 del E2E de Storage) | **hosting** v860 → **reglas de Firestore** (`deploy:prod:rules`) + **reglas de Storage** (`--only storage`) → **carga de la lista** (`scripts/ops/plazas_adultas_club.js --escribir`, 2 cuentas aprobadas por el titular: CD ARINAGA y CD DÍA, 1 uid cada uno; resto del documento del club intacto). Antes en testeo: E2E real 18/18, guard 99/99 (rojo 96/99 con las reglas anteriores), `verify` 360/360 | ENFORCED / ENFORCED · 0 tokens debug | 403 ✅ | ✅ Firestore 0 dif. · Storage vivas = repo (prod y testeo) · hosting `index.html`, `live.html`, `sw.js` y los 3 JS tocados = repo por sha256 (sello v860) |
| 2026-11-23 00:23 UTC | v861 · `81aebe6` · function `syncPlazasAdultas` (fase 2 de N5) en **MODO SOMBRA** | **una function nueva** (`deploy:prod:function -- functions:syncPlazasAdultas`): 2ª gen, Node 22, `europe-west1`, disparador `firestore.document.v1.written.withAuthContext` sobre `users/{uid}` (región `eur3`). Primer intento rechazado por la propagación del permiso de Eventarc (primera function de 2ª gen del proyecto); el reintento a los 4 min, correcto. `cronos_config/plazasAdultasSync` NO existe → sólo registra. Política de limpieza de imágenes en `europe-west1` **configurada el 23-11** (`functions:artifacts:setpolicy --location europe-west1 --days 1`: borra imágenes de más de 1 día, igual que `us-central1`). Guard 36/36, `verify` 361/361 | — (no se tocaron hosting ni reglas) | — | ✅ 23 functions ACTIVE en producción |
| 2026-11-24 ~15:10 UTC | v863 · `2825a9b` (v862 `1400ed5` + v863) · segundo factor TOTP del SuperAdmin, **código inerte** hasta activar Identity Platform en producción | **hosting** (`deploy:prod`, paso 1 de `PROPUESTA_MFA_SA.md` §5): 8 ficheros nuevos (`mfa.js` y las ramas en `auth.js`, `password.js`, `diagnostico.js`, `firebase-init.js`, `live.html`; `index.html` y `sw.js` con el sello y `cronos-cache-v863`). Sin cambios en reglas, functions ni Auth (Identity Platform **sin activar** en producción). Antes en testeo: T1–T7 (`9894650`, `6cc2de9`), guard `test_mfa_superadmin` 45/45, `verify` 361/362 (el que falló, `test_ocultar_coordinador_rules`, fue un `ECONNRESET` de red y dio 14/14 al repetirlo). Prueba del titular en producción con sello v863: el SA entra **sin** código y otra cuenta entra normal | ENFORCED / ENFORCED · 0 tokens debug · dominios sólo `.web.app`/`.firebaseapp.com` | 403 ✅ · 17→24 nov: 18 182 `VALID` → ALLOW, 2 `INVALID` → DENY, 9 `MISSING_UNKNOWN_ORIGIN` → DENY (medido 22:14 UTC) | ✅ Firestore 0 dif. · hosting `index.html`, `live.html`, `sw.js` y los 5 JS tocados = repo por sha256 (sello v863) |
| 2026-11-24 23:17 UTC | v863 · `2f3f968` (sin código nuevo) · **segundo factor TOTP del SuperAdmin ACTIVO en producción** (pasos 2 y 3 de `PROPUESTA_MFA_SA.md` §5) | **Auth, no código**: 2a.2 el titular pasó `cronos-futbol-app` a **Identity Platform** en la consola, con SMS inhabilitado (irreversible; la configuración leída antes y después solo difiere en `subtype FIREBASE_AUTH → IDENTITY_PLATFORM`) → 2b ~23:00 UTC `PATCH config?updateMask=mfa` comprobando antes el estado (HTTP 200; solo cambia `mfa.providerConfigs: [{TOTP ENABLED, adjacentIntervals 5}]`, `mfa.state` sigue `DISABLED` = sin SMS) → 3: el titular dio de alta el factor «Móvil» TOTP a las 23:10:38 UTC, con la **misma clave en 2 aparatos** (lectura en seco con `mfa_quitar_factor.js --proyecto prod`: 1 factor), y probó en producción, con resultado correcto según él: entrar desde cero con cada aparato, código malo y Cancelar, `live.html`, cambio de contraseña con reautenticación, clave maestra de Diagnóstico y otra cuenta que entra sin código. Facturación Blaze, tramo gratuito hasta 49 999 MAU, TOTP sin SMS: coste 0 €. Deshacer 2b = el mismo PATCH con `DISABLED`. Sin cambios en hosting, reglas ni functions | ENFORCED / ENFORCED · 0 tokens debug · dominios sólo `.web.app`/`.firebaseapp.com` | 403 ✅ · 17→24 nov: 18 395 `VALID` → ALLOW, 2 `INVALID` → DENY, 10 `MISSING_UNKNOWN_ORIGIN` → DENY | ✅ Firestore 0 dif. · configuración de Auth tras el alta = la de 2b (0 dif.) |
| 2026-11-25 01:00 UTC | v863 · `eff4933` (sin código nuevo) · **`syncPlazasAdultas` sale del modo sombra** (fase 2 de N5) | **Un documento de configuración, sin desplegar nada**: se crea `cronos_config/plazasAdultasSync` con `escribir: true` (con `currentDocument.exists=false`, así que sólo se crea si no existía), a las 01:00:58 UTC. Antes: E2E en testeo en sombra y con escritura (§4: el propio usuario no se añade, el Admin del club sí, quitar siempre; `authType = api_key`), y lectura de producción: las listas de CD DÍA y CD ARINAGA coinciden con quien tiene hoy una plaza de adultos, y la del ente individual queda pendiente a propósito (§4). La function sólo actúa cuando cambia `users/{uid}`: no recorre lo que ya existe. **Deshacer: borrar el documento** (vuelve al modo sombra al momento). Sin cambios en hosting, reglas ni functions | — (no se tocaron hosting, reglas ni Auth) | — | Listas releídas tras activar: sin cambios (DÍA ✓, ARINAGA ✓, ente sin lista a propósito) |
| 2026-11-26 13:26-13:35 UTC | v864 · `4335ee3` · **Fase 2 del MFA**: los poderes de SuperAdmin exigen una sesión abierta con segundo factor TOTP (`sign_in_second_factor == 'totp'`) | **23 functions** (`firebase deploy --only functions`, 13:26, las 23 a la primera: `_esSuperAdmin` exige el factor, `getMatchForSpectator` usa `_esSuperAdmin`, `deleteAuthUser` decide el alcance de SA una sola vez) → prueba del titular en producción (panel SA y contador de pendientes) → **reglas de Firestore** (`deploy:prod:rules`, 13:35: `isSuperAdmin()` exige `_conSegundoFactor()`). Sin cambios en hosting (v863) ni Auth. Antes: lectura de las cuentas SA de producción (13:20, `lee_sa_mfa.js prod`, sólo lectura): **1 cuenta (lista + claim), activa, con factor «Móvil» TOTP**; el titular volvió a entrar con código en sus 2 aparatos. En testeo (25-11): guard `test_mfa_fase2` 28/28 (rojo 4/16 antes), `verify` 363/363, lint 0, y prueba del titular con la sesión SA abierta más de 1 h (renovación del token) y escritura de Extras reflejada al instante. Una primera prueba con 2 pestañas de sesiones distintas y cambio de contraseña dio una aserción interna del SDK de Firestore 10.12.2 sin ningún `permission-denied`; no se repitió con una sola pestaña. Tras desplegar, Extras carga en producción | ENFORCED / ENFORCED · 0 tokens debug | 403 ✅ · 19→26 nov: 18 395 `VALID` → ALLOW, 2 `INVALID` → DENY, 11 `MISSING_UNKNOWN_ORIGIN` → DENY | ✅ Firestore 0 dif. · 23 functions en producción |
| 2026-12-01 ~00:18 UTC | v871 · `caba326` · **paquete de pérdida de red v865-v871**: recuperar sin pérdida (v865), SDK de Firebase servido desde el propio dominio (v866), sesión persistente sólo en la app instalada y empezar sin red (v867-v868), informes del partido que no se pierden al terminar sin red (v869-v870, el caso del CD Arinaga), abrir la app instalada sin red con el perfil guardado (v871) | **Sólo hosting** (`npm run deploy:prod`: 157 ficheros, 19 nuevos). Sin cambios en reglas, functions, Storage ni `firebase.json` desde v864 (`git diff 4335ee3..caba326`). Antes: `verify` 367/367 (366 en la pasada completa por un `ECONNRESET` de la Rules REST API en `test_reports_control`; suelto 34/34), lint 0, build OK; 0 partidos en juego en `live_matches` de producción (00:13). Validado en testeo con pruebas de campo E1, E3, E5, E8 y E9 (§4). Después: `sw.js` de producción en v871; los 19 ficheros cambiados desde v864, publicados == disco (sha256); el titular vio el sello **v871** en el iPad en producción | ENFORCED / ENFORCED · 0 tokens debug | 403 ✅ · 24 nov→1 dic: 7271 `VALID` → ALLOW, 20 `INVALID` → DENY, 4 `MISSING_UNKNOWN_ORIGIN` → DENY | ✅ Firestore 0 dif. · functions sin cambios |
| 2026-12-01 ~01:16 UTC | v872 · `4e641eb` (código en `dd548e5`) · **cada partido con su propio id de informes**: una sola función para el id en los tres flujos de despacho, con el id del directo al final; al empezar un partido se suelta el id del despacho anterior. Cierra el hallazgo del 30-11 (dos partidos del mismo día con el mismo rival y marcador se sobrescribían los informes), que venía de antes de v865 | **Sólo hosting** (`npm run deploy:prod`: 11 ficheros nuevos). Sin cambios en reglas, functions, Storage, `firebase.json` ni índices desde v871 (`git diff 6bcaa80..4e641eb`). Antes: `verify` 368/368, lint 0, build OK; 0 partidos en juego en `live_matches` de producción (01:08), para evitar el doble juego de informes de un partido terminado en v871 y reenviado en v872. Validado en testeo el 01-12 (§4): dos partidos con rival sin nombre y 1-0 → 76 informes con id distinto y dos `finished_index`. Después: `sw.js` de producción en v872; los 11 ficheros cambiados desde v871, publicados == disco (sha256); el titular vio el sello **v872** en el iPad en producción | ENFORCED / ENFORCED · 0 tokens debug | 403 ✅ · 24 nov→1 dic: 7271 `VALID` → ALLOW, 20 `INVALID` → DENY, 6 `MISSING_UNKNOWN_ORIGIN` → DENY | ✅ Firestore 0 dif. · functions sin cambios |

---

## 4. Estado de los puntos del auditor (actualizado el 2026-12-01)

Se dice para no afirmar más de lo hecho. Puntos de la reauditoría del 19-11, con lo que
está hecho y lo que sigue abierto:

| Punto del auditor | Estado |
|---|---|
| Storage rechaza club, audiencia o uploader incorrectos | ✅ **E2E real en testeo (22-11)**: `scripts/ops/e2e_storage_testeo.js` hace peticiones reales a Storage y Firestore con cuentas de los clubes E2E y un token temporal de App Check, que se borra al terminar. La primera pasada encontró dos agujeros: **N10**, sobrescribir un clip (cerrado en v858), y **N5**, compartir con familias sin estar en `plazasAdultas` (cerrado en v860). Resultado final: **18/18** (filas v858 y v860 de §3.3). Lo mantienen los guards `test_clips_video` (99/99) y `testeo_rol_storage_firestore.js`. No se ha repetido a través de la interfaz con clips grabados en un aparato |
| Partido completo con pérdida de red y recuperación | Cubierto por la batería (reloj, cola de sucesos, *replay*). Guion de prueba de campo escrito en `PRUEBA_PERDIDA_RED.md` (`daeb97f`). ❌ **1ª prueba de campo, 26-11 (noche), testeo v863**: iPad con `testcoach` (CD PRUEBA, Regional B; no con las cuentas de Norte del guion) y móvil con Director. Partido `regional-b-26112026-pwx8-2320`, comprobado en Firestore de testeo (sólo lectura, 27-11). Cronología (UTC): 23:22:54 inicio; 23:35:59–23:36:08 (min 13:04–13:14) **5 sucesos sin red** (gol, amarilla y lesión de CAMILO, gol visitante, cambio PEDRO→EFRÉN); app cerrada y **no abre sin red**; **23:39:54 nuevo inicio de sesión con contraseña** (Auth); 23:42:21–46 (min 19:26–19:52) el titular vuelve a registrar casi los mismos sucesos; 23:49:42 (min 26:47) último latido del iPad. **E1/E3 ❌**: los 5 sucesos sin red **sí llegaron** a `events` (la cola de v724 vive en `localStorage` y se vació al volver la red), pero **el estado del partido volvió al de antes del corte**: el documento queda en **3-1** con 4-2 en sucesos y sin los cambios de alineación, y hay sucesos repetidos por haberlos registrado otra vez. **Causas**: (A) «Recuperar partido» elige entre ranura local y nube por `updatedAt`, que también lo sube cada envío de la cola, así que ganó la foto de la nube anterior al corte y se descartó la ranura local, que sí tenía lo registrado sin red (`setup-modal.js`, `_recoveryTs`/`_doResumeMatch`); (B) sin red no se puede abrir porque la sesión vive en `sessionStorage` (v638) y muere al cerrar la app, y porque el SDK de Firebase no tiene copia en el Service Worker (v454). **E5 ⚠️**: el móvil recibió los datos, pero tuvo que volver a entrar en «en vivo» (debería ponerse al día solo). Arreglo en curso en testeo: Fase 1 (recuperación sin pérdida), Fase 2 (abrir sin red: SDK servido desde el propio dominio y sesión persistente **sólo en la app instalada**, con límite, decisión del titular del 27-11) y Fase 3 (repetir E1/E3/E5 con las cuentas de Norte). ✅ **E1 repetida el 28-11 (madrugada), testeo v870**: iPad con la app de testeo instalada y `testcoach` (CD PRUEBA, Regional B; otra vez no con Norte) y móvil con Director siguiendo el directo. Partido `regional-b-28112026-3tnw-0239`, comprobado en Firestore de testeo (sólo lectura, 28-11 02:46 UTC). Corte en el iPad hacia el minuto 1 y vuelta de la red hacia el minuto 4; sin red registró gol, tarjeta y lesión, que el móvil no vio durante el corte y recibió todos al volver la red. En Firestore: **4 sucesos, los 4 con identificador distinto y en orden** (gol local 1T 01:26 a las 02:40:46, gol visitante 1T 02:16, lesión 1T 02:21, amarilla 1T 02:25 a las 02:41:45), **ningún repetido**; marcador **1-1**, que cuadra con los sucesos; estado `finished` con el sello `estadoAt` de v865 y **sin `autoClosed`** (el estado sí llegó, a diferencia del 26-11); `live_index` igual (finalizado, 1-1). El gol visitante de 02:16 no figuraba en su relato, pero cuadra con el 1-1. Los informes del final (v870) se crearon y se confirmaron en menos de 1 s: 18 copias del entrenador, 18 de staff y 2 de familias, con 1 gol, 1 tarjeta y 1 lesionado. Variación respecto al guion: lesión en lugar de cambio. ✅ **Informes al terminar sin red (v869-v870)**, misma noche, partido de prueba anterior 2-2: los informes se crearon **sin red a las 02:29:51 UTC** y llegaron al servidor **a las 02:32:50**, al volver la conexión, completos (38 documentos: 18 entrenador, 18 staff, 2 familias). Es el caso que falló en producción con v863 (cuatro partidos de un entrenador del CD Arinaga, entre el 30-10 y el 27-11, con 1 solo informe de staff y 0 copias suyas; los del 20-11 y 27-11 se reconstruyeron el 28-11 a partir de los sucesos guardados, con su autorización; arreglo en `910fbdd`). Nota menor que ya venía de antes: el índice ligero `finished_index` guarda `eventsCount: 0` (no afecta a la repetición ni a los informes). Del partido 2-2 (`regional-b-28112026-3tnw-0228`, ya borrado del directo; leído con la lectura en el pasado de Firestore, ≤ 1 h): **8 sucesos distintos y en orden**, los de la 2ª parte (02:29) ausentes del servidor a las 02:31 y presentes a las 02:34, sin repetidos. ⚠️ **E3, 28-11 (02:56-03:10 UTC), testeo v870**, misma cuenta y aparatos. Partido `regional-b-28112026-3tnw-0256`, creado con red; inicio de sesión con contraseña a las 02:55:49 (Auth), así que la regla de las 12 h no influye. Gol con red a las 02:58:01; después, sin red, amarilla, lesión, gol visitante, dos goles locales y un cambio (02:58:25-02:58:37). App cerrada del todo y reabierta desde el icono sin red: **❌ salió la pantalla de acceso**. El texto que vio («Sin conexión: para entrar con contraseña hace falta red…») es el error del formulario al pulsar ENTRAR sin red, no lo que mostró al abrir. Revisado el código: nada cierra la sesión al salir (al cerrar sólo se guarda el estado del partido) y las comprobaciones del arranque leen de la caché. Hipótesis abiertas: (H1) el iPad no la abrió como app instalada (sello sin «· app», o el icono añadido sin «Abrir como app web») y la sesión quedó en `sessionStorage`; (H2) la comprobación de la cuenta al arrancar sin red acabó en `signOut` con otro mensaje que el error de ENTRAR tapó. Al volver la red: inicio de sesión **con contraseña a las 03:09:27** (Auth; él recuerda que entró directo, pendiente de aclarar), «Recuperar partido» y fin a las 03:10:14. **✅ Nada se perdió**: el partido queda finalizado, **3-1**, con **8 sucesos distintos y en orden**, **sin repetidos**, sin `autoClosed` y con `live_index` igual; informes creados a las 03:10:17 y confirmados en 1 s (18 del entrenador, 18 de staff y 2 de familias; 3 goles, 1 amarilla, 1 lesión). Es la primera prueba real de «abrir sin red» de v867-v868 (E9 no se había hecho). ✅ **Partido normal con red** (`regional-b-28112026-3tnw-0320`, 03:20 UTC): llega al servidor en 32 ms; en juego, 1-0, 3 sucesos distintos y en orden; el estado en el servidor va al día y `live_index` coincide. Primero pareció que no aparecía: no había pulsado «CONTINUAR AL PARTIDO», y el documento del directo nace ahí. Causa de E3 encontrada en el código (H2): al arrancar, la comprobación del perfil esperaba al servidor con un tope de 4 s y, sin red, acababa en la pantalla de acceso con la sesión viva. Arreglo **v871** (`af083de`): en la app instalada (no SA) con sesión válida, el perfil se lee al instante de la caché o de una copia propia verificada (12 h), aviso «📴 Sin conexión — trabajando en este dispositivo», revalidación al volver la red y «Recuperar» sin esperar a la nube. ✅ **E3 repetida el 30-11 (23:11-23:20 UTC), testeo v871**: iPad con la app de testeo instalada y `testcoach` (CD PRUEBA, Regional B) y móvil con Director. Partido `regional-b-30112026-toe4-2311`, comprobado en Firestore de testeo (sólo lectura, 30-11). Inicio de sesión con contraseña a las 23:11:41 (Auth) y **ninguno después**: **al reabrir sin red desde el icono no pidió contraseña** y recuperó el partido. Con red, 3 sucesos (gol, lesión, amarilla, 23:12:33-41); sin red, 4 (gol visitante, gol local, lesión, amarilla, 23:15:38-46). Al volver la red y entrar de nuevo, el móvil del Director recibió los sucesos. En Firestore: **7 sucesos con identificador distinto, en orden y sin repetidos**; marcador **2-1**, que cuadra con los goles; finalizado a las 23:20:33 sin `autoClosed`; `live_index` igual; 38 informes creados a las 23:20:52 (18 del entrenador, 18 de staff y 2 de familias; 2 goles, 2 tarjetas, 2 lesionados) y `finished_index` a las 23:20:55. Sin comprobar todavía: los avisos 📴/📶 en pantalla y el registro de arranque del sello. ✅ **E8 y E5, 30-11 (23:45-23:57 UTC), testeo v871**, misma cuenta y aparatos; comprobado en Firestore de testeo (sólo lectura). Partido previo con red `regional-b-30112026-toe4-2345`: 4 sucesos distintos, en orden y sin repetidos, 2-0, finalizado a las 23:48:24 y `live_index` igual. **E8** (confirmada por el titular: creado sin red), partido `regional-b-30112026-toe4-2350`: creado y empezado en el iPad hacia las 23:50 sin red; 3 sucesos sin red (lesión, gol, amarilla, 23:50:35-40) **antes de que el partido existiera en el servidor**, que lo recibió entero a las **23:52:08**, al volver la red (renovación de la sesión a las 23:52:07). **E5**: con el móvil del Director sin red ~30 s, 3 sucesos en el iPad (gol, amarilla, lesión, 23:53:21-33); al volver la red el móvil **se puso al día solo**, sin volver a entrar. Resultado: **6 sucesos distintos, en orden y sin repetidos**, 2-0, finalizado a las 23:57:31 sin `autoClosed`, `live_index` igual. ⚠️ **Hallazgo anterior a v865 (también en producción v863):** el identificador de los informes es entrenador + fecha + rival + marcador (`match-reports-auto.js`, `match-reports-send.js`, `collective-report.js`). Los dos partidos fueron el mismo día, contra «rival» (sin nombre) y 2-0, así que los 38 informes del segundo (23:57:40) **sobrescribieron** los del primero (23:48:26), y lo mismo `finished_index`. Datos de prueba, nada que recuperar. En uso real exige repetir rival y marcador el mismo día (torneos, rival sin nombre). Arreglo propuesto aparte (v872, primero en testeo). ✅ **Arreglado en v872 (`dd548e5`), probado en testeo el 01-12 (00:54-00:58 UTC)**: una sola función forma el id para los tres flujos de despacho (`js/coach/comms/match-report-id.js`) y, con partido en directo, le añade el id del directo; sin directo queda el formato de siempre, y los informes antiguos no se tocan (los lectores usan el campo `matchId`). Además, al empezar un partido se suelta el id del despacho anterior, que el envío manual y el informe colectivo reutilizaban. Guard `test_id_informes_por_partido` 30/30 (0/20 con el código anterior); `verify` 368/368. Prueba del titular con `testcoach`: dos partidos seguidos el mismo día, rival sin nombre y **1-0** (`regional-b-01122026-pclo-0054` y `…-0057`), comprobados en Firestore de testeo (sólo lectura): **76 informes con id distinto** (38 + 38, cada uno con el id de su directo), **dos entradas en `finished_index`**, y los informes del primero sin ninguna escritura posterior a su final (00:57:02). No quedó comprobado el envío manual a mitad del segundo partido (no hay informes suyos antes del final): lo cubre el guard. ✅ **E9, 01-12 (~00:07-00:09 UTC), testeo v871**, `testcoach`: en **Safari** pide contraseña siempre; en la **app instalada** entra sin contraseña; con un partido en juego, saliendo de la app **en modo avión** y volviendo a entrar, entra sin contraseña. En Auth (sólo lectura): último inicio de sesión con contraseña a las 00:07:48 y **ninguno después**; el partido `regional-b-01122026-pclo-0007` se creó a las 00:07:57 y su última escritura con red fue a las 00:08:10, coherente con el corte. ✅ **Pruebas de pérdida de red en testeo completas en v871: E1, E3, E5, E8 y E9.** Sin comprobar todavía: los avisos 📴/📶 y el registro del sello. Límite conocido: con Wi-Fi conectado sin internet la app cree tener red y sigue esperando unos 8 s |
| Restauración de Firestore y Auth desde copias externas | ✅ **Primer simulacro hecho el 22-11** (`RECUPERACION.md`, registro de simulacros): 47/47 colecciones idénticas, uids de `users` que casan con Auth 9/10 y claims 8/10, con los huérfanos explicados; RTO unos 14 min, sin contar el volcado a `(default)` ni la reimportación de Auth. Se repite cada seis meses; `npm run backup:estado` avisa. ⏳ Qué hace `auth:export/import` con el factor TOTP del SuperAdmin está **sin medir** (`RECUPERACION.md` 7.4) |
| Logs sin datos personales innecesarios | ✅ **Backend (v848)**: 66 llamadas de `functions/` revisadas; correo enmascarado, sin URL con token y error SMTP filtrado (`test_logs_sin_pii.js`). ✅ **Consola del navegador (v857, en producción el 22-11)**: 638 llamadas `console.*` revisadas y 6 fugas corregidas (`test_consola_sin_pii.js`). ✅ **Retención de Cloud Logging** fijada en **180 días** desde el 22-11 (`RECUPERACION.md` Parte 6) |
| Monitorización y alertas (App Check, errores, correo) | ✅ **Alertas A1–A5 activas en producción desde el 22-11** (`RECUPERACION.md` Parte 6): A1 purga o borrado incompletos, A2 fallo de correo, A3 errores de functions, A4 rechazos de App Check (más de 50 por hora), A5 disponibilidad de la web. Avisan por correo al titular; probadas en testeo y, en producción, con líneas `[PRUEBA]`. No cubren, por decisión documentada allí: el fallo de la copia diaria (lo cubre un recordatorio semanal), los intentos repetidos de inicio de sesión y el gasto anómalo. ✅ **El gasto anómalo lo cubren presupuestos de facturación** (revisado el 26-11): uno nuevo de 1 € **sólo para producción**, con avisos al 50/90/100 % real y al 100 % previsto, más el general de la cuenta al 1 %. Gasto real de noviembre: 0,19 € en producción y 0,41 € en la cuenta, por Cloud Scheduler (6 tareas, 3 gratis), copias y PITR, y la restauración del simulacro. Secret Manager vuelve a 0 € tras destruir 4 versiones sin uso en `cronos-basket-test`. Detalle en `RECUPERACION.md` Parte 6 |
| Pentest independiente | Alcance escrito en `PENTEST_ALCANCE.md` (sólo testeo). P1 a P4 hechos (functions de testeo iguales a `HEAD` desde el 25-11); ⏳ P5–P8 y la elección del proveedor, pendientes de decisión del titular |
| `syncPlazasAdultas`, fase 2 de N5 (no estaba en la lista; se añade) | **Producción, en modo sombra desde v861**: del 23-11 00:23 al 24-11 23:56 UTC, 0 invocaciones. Disparador bien montado (Eventarc, `eur3`, `users/{uid}`), pero ningún documento `users` se modificó en ese periodo. ✅ **E2E real en testeo, 25-11** (tras P3), con escrituras de usuario de verdad (sesión + App Check) en `allRoles` del entrenador E2E NORTE, añadiendo y quitando una plaza `senior`: **(1) sombra, 00:36 UTC**: el propio entrenador → «NO se añade (el propio usuario)»; el Admin del club → «añadiría (Admin del club (claim))»; quitar → «quitaría» en los dos casos. **(2) Escritura activada, 00:39 UTC** (`cronos_config/plazasAdultasSync.escribir = true`, sólo durante la prueba): con el propio entrenador la lista sigue en 0; con el Admin pasa a **1** (el entrenador entra) y al quitar vuelve a **0**. 🔑 Para un usuario final llega **`authType = api_key`** y `authId` = su uid (firebase-functions 7.4 no tiene un valor propio para el usuario final), así que la autoridad se decide bien por `authId`. Al terminar: documento de configuración borrado (testeo vuelve a modo sombra), 0 tokens de depuración, y `allRoles` y `plazasAdultas` idénticos a la foto inicial. Visto de paso: las reglas dejan que un usuario se escriba en su propio `allRoles` una plaza con `isAuthorized: true`. Es conocido (`allRoles` no es fuente de confianza) y la function lo rechaza; queda para el pentest (S2). **Lectura en producción, 25-11 00:45 UTC** (sólo lectura): las listas de CD DÍA y CD ARINAGA coinciden con quien tiene hoy una plaza de adultos viva. ⚠️ **El ente individual `individual_mtvek1ck_1590` no tiene lista, y su dueño y admin (`9EBsRy…`, entrenador de Regional A) debería estar en ella.** No se le añade por decisión del titular: el ente no tiene activado el extra «Vídeos», así que hoy no le cambia nada. **Cuando se le active «Vídeos», añadirlo** con `scripts/ops/plazas_adultas_club.js --proyecto prod --club individual_mtvek1ck_1590 --uid 9EBsRy --escribir` (probado en seco: lo acepta). 🔧 **Carencia de la function con los entes**: `_autoridadPlazasAdultas` rechaza al propio usuario antes de mirar sus claims, así que el dueño de un ente individual, que es su único staff, nunca entra en la lista al editar su perfil; sólo el SA podría meterlo. Mejora posible, con guard, testeo y permiso: aceptar al propio usuario si su **claim** es `individual` del mismo ente y el ente lo tiene como `adminUid`. ✅ **Escritura activada en producción el 25-11 a las 01:00 UTC** (fila de §3.3) |
| Segundo factor del SuperAdmin (no estaba en la lista; se añade) | ✅ TOTP activo en testeo y producción (24-11, `PROPUESTA_MFA_SA.md`, fila de §3.3). ✅ **Fase 2 activa en producción el 26-11** (v864, `4335ee3`): reglas y functions exigen que la sesión de SA se haya abierto con TOTP (fila de §3.3) |
