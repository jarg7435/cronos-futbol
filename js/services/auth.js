/**
 * auth.js - Gestión de Autenticación y Autorización
 * Chronos Fútbol — v5.1 (multi-rol sin queries, compatible con firestore rules)
 */

// Selección de rol y arranque: extraídos a ./auth/role-launch.js. Se
// importan porque este archivo sigue llamándolos y publicando sus alias.
import { enterApp, showRoleSelection, selectOption } from './auth/role-launch.js';

// ── Estado Local ──────────────────────────────────────────────
let _isLoginMode = true;
let _addingRoleTimestamp = 0;
const _ADDING_ROLE_TIMEOUT_MS = 30000; // 30s safety net contra _addingRole estancado
// 🛡️ v830 · Versiones de los textos legales que se aceptan al registrarse.
// Se guardan en users/{uid} (gdprConsentVersion / dpaVersion) como evidencia.
// Súbelas cuando cambie de forma sustancial privacy.html o encargo.html.
const CRONOS_PRIVACY_VERSION = '2026-10-19';   // privacy.html v2.0
const CRONOS_DPA_VERSION     = '2026-10-19';   // encargo.html v1.0 (art. 28)

// ── Cambiar entre Login y Registro ──────────────────────────
export async function switchTab(tab) {
    _isLoginMode = (tab === 'login');

    // ⚠️ AQUÍ NO SE PONEN CLASES DE MODO EN EL FORMULARIO. Hubo un
    //    `classList.toggle('mode-login'/'mode-register')` con reglas en
    //    style.css gobernando la casilla del RGPD: era la quinta capa apilada
    //    sobre lo mismo. Producción no lo tiene y allí funciona. Esta función
    //    es la de producción, línea por línea.

    // ── Estilos de las pestañas ──────────────────────────────
    const loginTab = document.getElementById('tab-login');
    const regTab   = document.getElementById('tab-register');
    if (loginTab) {
        loginTab.style.color        = _isLoginMode ? '#58a6ff' : '#7d8590';
        loginTab.style.borderBottom = _isLoginMode ? '2px solid #58a6ff' : '2px solid transparent';
    }
    if (regTab) {
        regTab.style.color        = !_isLoginMode ? '#58a6ff' : '#7d8590';
        regTab.style.borderBottom = !_isLoginMode ? '2px solid #58a6ff' : '2px solid transparent';
    }

    // ── Limpiar mensaje de error ─────────────────────────────
    // No limpiar el error al ir a login (puede haber un mensaje pendiente de ver)
    if (!_isLoginMode) {
        const errorEl = document.getElementById('auth-error');
        if (errorEl) errorEl.textContent = '';
    }

    // ── Mostrar/ocultar sección de contraseña según modo ────
    // En login: solo campo contraseña simple
    // En registro: campos contraseña + confirmar + rol + extras
    const loginPwdSec    = document.getElementById('login-pwd-section');
    const registerPwdSec = document.getElementById('register-pwd-section');
    if (loginPwdSec)    loginPwdSec.style.display    = _isLoginMode ? 'block' : 'none';
    if (registerPwdSec) registerPwdSec.style.display = _isLoginMode ? 'none'  : 'block';

    // ── Mostrar/ocultar selector de rol ──────────────────────
    const roleCont = document.getElementById('role-container');
    if (roleCont) roleCont.style.display = _isLoginMode ? 'none' : 'block';

    // GDPR: mostrar/ocultar consentimiento (solo visible en modo registro)
    //
    // ⚠️⚠️ ESTAS CUATRO LÍNEAS SON LAS DE PRODUCCIÓN. No las "mejores": entre
    //    v485 y v490 se sustituyeron por una clase del <body> con una hoja de
    //    !important, y eso fue lo que rompió el registro en testeo mientras
    //    producción seguía funcionando con esto. Si hay que tocar algo aquí,
    //    primero descarga cronos-futbol-app y compara.
    const gdprCont = document.getElementById('gdpr-consent-container');
    if (gdprCont) gdprCont.style.setProperty('display', _isLoginMode ? 'none' : 'block', 'important');
    // Resetear el checkbox al volver a login para que el consentimiento sea explicito
    const gdprChk = document.getElementById('gdpr-consent');
    if (gdprChk && _isLoginMode) gdprChk.checked = false;
    const dpaChk = document.getElementById('dpa-consent');   // v830 · igual
    if (dpaChk && _isLoginMode) dpaChk.checked = false;

    // Pie de Política de Privacidad: solo visible en modo login (el modo
    // registro ya tiene el enlace dentro del checkbox de consentimiento).
    const privacyFooter = document.getElementById('privacy-link-footer');
    if (privacyFooter) privacyFooter.style.setProperty('display', _isLoginMode ? 'block' : 'none', 'important');

    // ── Actualizar texto del botón ENTRAR ────────────────────
    const authBtn = document.getElementById('auth-btn');
    if (authBtn) authBtn.textContent = _isLoginMode ? 'ENTRAR' : 'REGISTRARSE';

    // ── RGPD: en modo registro el botón se deshabilita hasta aceptar ──
    // Se conecta el listener una sola vez (idempotente) y se sincroniza
    // el estado del botón con el estado actual del checkbox.
    if (gdprChk && authBtn) {
        if (!gdprChk._gdprWired) {
            gdprChk.addEventListener('change', syncAuthBtnConsent);
            gdprChk._gdprWired = true;
        }
        syncAuthBtnConsent();
    }

    if (!_isLoginMode) {
        // Modo registro: cargar clubes y mostrar campos según rol
        loadClubOptions();
        handleRoleChange();
    } else {
        // Modo login: ocultar todos los campos extra del registro
        ['club-container', 'new-club-container', 'individual-name-container',
         'player-name-container', 'category-container', 'entity-type-container',
         'ind-team-container'].forEach(id => {
            const el = document.getElementById(id);
            if (el) el.style.display = 'none';
        });
    }
}

// ── RGPD: pista visual sobre #auth-btn según el consentimiento ──────
//
// ⚠️⚠️ ESTE BOTÓN YA NO SE DESHABILITA. Antes, en modo registro, se ponía
//    `authBtn.disabled = true` mientras la casilla de la Política de
//    Privacidad estuviera sin marcar. Un botón `disabled` no dispara submit,
//    no ejecuta nada y NO ESCRIBE NADA EN LA CONSOLA: el formulario se queda
//    muerto al pulsar y no hay ni una pista de por qué. Es exactamente el
//    síntoma reportado ("se queda bloqueado, sin errores en consola").
//
// 🔑 Y el bloqueo era REDUNDANTE: doAuth() ya comprueba el consentimiento y
//    responde con "Debes aceptar la Política de Privacidad para registrarte."
//    Es decir, había dos guardianes para lo mismo — uno que lo explica y otro
//    que enmudece el botón antes de que el primero llegue a hablar. Se queda
//    el que explica.
//
// El requisito RGPD no se relaja: sin marcar la casilla NO se registra a
// nadie. Solo cambia que ahora se dice por qué.
function syncAuthBtnConsent() {
    const authBtn = document.getElementById('auth-btn');
    const gdprChk = document.getElementById('gdpr-consent');
    if (!authBtn) return;
    const faltaConsentimiento = !_isLoginMode && !(gdprChk && gdprChk.checked);
    // El botón SIEMPRE queda pulsable; la opacidad es solo una pista.
    authBtn.disabled = false;
    authBtn.style.opacity = faltaConsentimiento ? '0.6' : '1';
    authBtn.style.cursor  = 'pointer';
    authBtn.title = faltaConsentimiento
        ? 'Acepta la Política de Privacidad para poder registrarte'
        : '';
}

// ── Cargar Clubes y Administradores Individuales en el selector ──────
export async function loadClubOptions() {
    const select = document.getElementById('auth-club-select');
    if (!select) return;

    select.innerHTML = '<option value="">⏳ Cargando opciones...</option>';

    // ⚠️⚠️ v544 · ESTE BLOQUE ES EL DE PRODUCCIÓN, VERBATIM. NO SE "MEJORA".
    //    En v543 lo cambié por una espera a `_cronosFirebaseReady` con botón de
    //    reintento, persiguiendo un ERR_NETWORK_CHANGED. Producción (v539) no
    //    tiene nada de eso y el registro le funciona al autor sin un fallo,
    //    comprobado por él en A/B contra testeo el 2026-08-16. Si algún día hay
    //    que tocarlo, se toca PRIMERO en producción y se comprueba allí; aquí
    //    sólo se copia (regla de v492, pagada con siete rondas).
    let fa = window._cronos_auth;
    if (!fa) {
        for (let i = 0; i < 8; i++) {
            await new Promise(r => setTimeout(r, 500));
            fa = window._cronos_auth;
            if (fa) break;
        }
    }
    if (!fa || !fa.db) {
        select.innerHTML = '<option value="">⚠️ Firebase no disponible. Recarga la página.</option>';
        return;
    }

    try {
        const m = await import('https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js');

        // Cargar clubs y entes individuales
        let clubsHtml = '';
        let indivHtml = '';
        let clubsLoaded = false;
        let indivLoaded = false;
        try {
            // FIX (SEC-008): leer desde clubs_public (lectura publica, sin
            // autenticacion) en vez de clubs. clubs_public es el espejo que
            // mantiene la Cloud Function syncClubPublic con solo name/type/status,
            // por lo que el formulario de registro funciona para usuarios no
            // autenticados sin exponer los campos sensibles de clubs.
            //
            // 🔒 v760 · SÓLO LO ACTIVO. Antes se enseñaba todo lo que no fuera
            // 'blocked': cualquier otro estado raro, o un espejo sin nombre,
            // entraba en la lista. Ahora pasa únicamente lo que está 'active'
            // (o sin estado: los espejos antiguos no lo llevaban) y tiene
            // nombre. Un club BORRADO no llega aquí: syncClubPublic borra su
            // espejo al borrarse `clubs/{id}`.
            const _esVigente = (c) => !!(c && c.name) && (!c.status || c.status === 'active');
            // 🔴 v825 · LA PRIMERA VISITA. En un navegador sin estrenar,
            // Firestore no conecta hasta el primer token de App Check (>10 s),
            // se marca «sin conexión» y `getDocs` NO falla: devuelve la caché,
            // vacía → «No hay clubes» y el alta (y la invitación) sin club.
            // Medido en testeo y en producción el 2026-10-19. Se espera al
            // token y, si aun así sale una caché vacía, se pregunta al SERVIDOR.
            if (typeof window.cronosAppCheckListo === 'function') {
                try { await window.cronosAppCheckListo(30000); } catch (e) { /* sigue */ }
            }
            let clubsSnap = await m.getDocs(m.collection(fa.db, 'clubs_public'));
            for (let _i = 0; _i < 3 && clubsSnap.empty && clubsSnap.metadata && clubsSnap.metadata.fromCache; _i++) {
                await new Promise(r => setTimeout(r, 2000 * (_i + 1)));
                try { clubsSnap = await m.getDocsFromServer(m.collection(fa.db, 'clubs_public')); }
                catch (e) { if (String((e && e.code) || '') !== 'unavailable') throw e; }
            }
            if (!clubsSnap.empty) {
                clubsSnap.forEach(doc => {
                    const club = doc.data();
                    if (_esVigente(club)) {
                        if (club.type === 'individual') {
                            // Ente individual (clubs con type=individual)
                            const name = club.name || doc.id;
                            indivHtml += '<option value="individual:' + doc.id + '">👤 ' + name + '</option>';
                        } else {
                            // Club normal
                            clubsHtml += '<option value="club:' + doc.id + '">🏟️ ' + (club.name || doc.id) + '</option>';
                        }
                    }
                });
                clubsLoaded = true;
                if (indivHtml) indivLoaded = true;
            }
        } catch(e) {
            console.warn('[Chronos] Error cargando clubs_public:', e.message);
        }

        // 🔒 v760 · Aquí se añadían también los documentos de la colección
        // antigua `individuals` (sólo con sesión iniciada). Esa colección ya
        // no la escribe el alta de entes —viven en `clubs` con su espejo—, está
        // VACÍA en producción (medido el 2026-09-24), y cualquier resto que
        // quedara en ella se habría listado aunque el ente ya no existiera en
        // `clubs_public`. Además enseñaba el CORREO del ente en la opción. La
        // lista sale sólo del espejo público.

        // Construir HTML combinado
        if (!clubsLoaded && !indivLoaded) {
            select.innerHTML = '<option value="">No hay clubes ni administradores individuales registrados aún</option>';
            return;
        }

        let html = '<option value="">-- Selecciona --</option>';
        if (clubsHtml) {
            html += '<option value="" disabled style="color:#8b949e;">── Clubes ──</option>';
            html += clubsHtml;
        }
        if (indivHtml) {
            html += '<option value="" disabled style="color:#8b949e;">── Usuarios Individuales ──</option>';
            html += indivHtml;
        }
        select.innerHTML = html;

        // ── Listener: al cambiar el selector de entidad ──
        // ESTRATEGIA: NO intentar leer hasAdmin desde Firestore (falla por permisos
        // cuando el usuario no está autenticado). En su lugar, simplemente habilitar
        // los roles compatibles con el tipo de entidad seleccionada y dejar que
        // doAuth() haga la validación completa de la logística de registro.
        if (!select._indListener) {
            select._indListener = true;
            select.addEventListener('change', async function() {
                const val = this.value;
                const roleSelect = document.getElementById('auth-role');
                if (!roleSelect) return;
                const currentRole = roleSelect.value;

                if (val.startsWith('individual:')) {
                    // ══════════════════════════════════════════════════════
                    //  🔑🔑 v598 · BAJO UN ENTE YA NO HAY "ENTRENADOR INDIVIDUAL"
                    //
                    //  Encargo del autor (2026-08-21): el Entrenador Individual y
                    //  el Administrador Individual «pasan a ser obligatoriamente
                    //  el mismo ente único», porque un entrenador personal
                    //  gestiona su propia cuenta y su propio panel. Debajo de él
                    //  sólo cuelgan «el resto de padres/tutores».
                    //
                    //  Así que aquí quedan DOS roles, no tres:
                    //    · individual → Entrenador Administrador Individual (él)
                    //    · parent     → Padre/Madre/Tutor de su entorno
                    //  `user` (Entrenador Individual) deja de ofrecerse.
                    //
                    //  ⚠️ DEJAR DE OFRECERLO NO ES REVOCARLO. Las plazas `user`
                    //  que ya cuelguen de un ente siguen vivas y siguen viéndose
                    //  en el SuperAdmin (decisión del autor): se cierra la puerta
                    //  a altas nuevas sin tocar ni un dato de producción, que es
                    //  lo mismo que se hizo con los `permissions` de la v597.
                    // ══════════════════════════════════════════════════════
                    const ROLES_BAJO_ENTE = ['parent', 'individual'];
                    const roleOptions = roleSelect.querySelectorAll('option');
                    roleOptions.forEach(opt => {
                        if (ROLES_BAJO_ENTE.includes(opt.value)) {
                            opt.disabled = false;
                            opt.style.color = '';
                        } else {
                            opt.disabled = true;
                            opt.style.color = '#4d5566';
                        }
                    });

                    // ⚠️ El repliegue es a 'parent', NO a 'user': 'user' acaba de
                    //    quedar deshabilitado, y dejar seleccionada una opción
                    //    `disabled` deja el formulario en un estado que el
                    //    usuario no puede corregir sin tocar otra cosa antes.
                    if (!ROLES_BAJO_ENTE.includes(currentRole)) {
                        roleSelect.value = 'parent';
                    }

                    // Sincronizar el selector de tipo de entidad
                    const entityTypeEl = document.getElementById('auth-entity-type');
                    if (entityTypeEl) entityTypeEl.value = 'individual';

                    if (typeof handleRoleChange === 'function') handleRoleChange();

                } else if (val.startsWith('club:') || val === '') {
                    // ── Se seleccionó un club o se deseleccionó ──
                    // Rehabilitar todas las opciones de rol
                    const roleOptions = roleSelect.querySelectorAll('option');
                    roleOptions.forEach(opt => {
                        opt.disabled = false;
                        opt.style.color = '';
                    });

                    // Si el rol era 'individual' (admin individual), restaurar a entrenador
                    if (currentRole === 'individual') {
                        roleSelect.value = 'user';
                    }

                    // Sincronizar el selector de tipo de entidad
                    const entityTypeEl = document.getElementById('auth-entity-type');
                    if (entityTypeEl && val.startsWith('club:')) entityTypeEl.value = 'club';

                    if (typeof handleRoleChange === 'function') handleRoleChange();
                }
            });
        }
    } catch(e) {
        console.error('[Chronos] Error cargando opciones:', e);
        select.innerHTML = '<option value="">⚠️ Error al cargar — actualiza la página</option>';
        setTimeout(() => loadClubOptions(), 2000);
    }
}

// ── Manejar Cambio de Tipo de Entidad (Club vs Individual) ──
export function handleEntityChange() {
    const entityType = document.getElementById('auth-entity-type')?.value;
    const clubSelectEl = document.getElementById('auth-club-select');
    const clubLabel = document.getElementById('auth-club-label');
    const clubHint = document.getElementById('auth-club-hint');
    const roleSelect = document.getElementById('auth-role');

    if (entityType === 'individual') {
        // Mostrar selector con solo entidades individuales
        if (clubLabel) clubLabel.textContent = '👤 Selecciona tu Entidad Individual';
        if (clubHint) clubHint.textContent = 'Elige el ente individual configurado por el SuperAdmin.';
        // Deshabilitar opciones de club en el desplegable
        if (clubSelectEl) {
            const options = clubSelectEl.querySelectorAll('option');
            options.forEach(opt => {
                if (opt.value.startsWith('club:') || (opt.value === '' && opt.textContent.includes('Club'))) {
                    opt.style.display = 'none';
                    opt.disabled = true;
                } else {
                    opt.style.display = '';
                    opt.disabled = false;
                }
            });
            // Si la opción seleccionada actualmente es un club, resetear
            if (clubSelectEl.value.startsWith('club:')) {
                clubSelectEl.value = '';
            }
        }
        // Deshabilitar roles que no tienen sentido bajo individual (club_admin, director, coordinator)
        if (roleSelect) {
            const roleOptions = roleSelect.querySelectorAll('option');
            roleOptions.forEach(opt => {
                // ⚠️ v593 · startsWith, no includes: el coordinador son ahora
                // TRES opciones ('coordinator_f7', '_f11', '_f711') y una lista
                // cerrada las habría dejado seleccionables bajo un ente
                // individual, donde el rol no existe.
                if (['club_admin', 'director'].includes(opt.value) ||
                    String(opt.value).startsWith('coordinator')) {
                    opt.disabled = true;
                    opt.style.color = '#4d5566';
                } else {
                    opt.disabled = false;
                    opt.style.color = '';
                }
            });
        }
    } else {
        // Mostrar selector con solo clubes
        if (clubLabel) clubLabel.textContent = '🏟️ Selecciona tu Club';
        if (clubHint) clubHint.textContent = '';
        if (clubSelectEl) {
            const options = clubSelectEl.querySelectorAll('option');
            options.forEach(opt => {
                if (opt.value.startsWith('individual:') || (opt.value === '' && opt.textContent.includes('Individual'))) {
                    opt.style.display = 'none';
                    opt.disabled = true;
                } else {
                    opt.style.display = '';
                    opt.disabled = false;
                }
            });
            // Si la opción seleccionada actualmente es un individual, resetear
            if (clubSelectEl.value.startsWith('individual:')) {
                clubSelectEl.value = '';
            }
        }
        // Rehabilitar todos los roles
        if (roleSelect) {
            const roleOptions = roleSelect.querySelectorAll('option');
            roleOptions.forEach(opt => {
                opt.disabled = false;
                opt.style.color = '';
            });
        }
    }
    if (typeof handleRoleChange === 'function') handleRoleChange();
}

// ── Manejar Cambio de Rol ────────────────────────────────────
export function handleRoleChange() {
    // 🎯 v593 · El desplegable desglosa el coordinador en tres opciones
    // ('coordinator_f7' | '..._f11' | '..._f711'). TODO lo que sigue razona
    // con el rol de siempre; el tipo se guarda aparte. Ver la nota de
    // _cronosParseRoleValue en js/core/utils.js.
    const _rawRole = document.getElementById('auth-role')?.value;
    const _parsed  = (typeof window._cronosParseRoleValue === 'function')
        ? window._cronosParseRoleValue(_rawRole)
        : { role: _rawRole, coordinatorType: '' };
    const role = _parsed.role;

    const isParent              = (role === 'parent');
    const isClubAdmin           = (role === 'club_admin');
    const isIndividual          = (role === 'individual');
    const isEntrenador          = (role === 'user');
    // 🏢 v810 · Directivo / Empleado: elige club o ente como el entrenador y la
    // familia, pero SIN equipo ni categoría (ve todos los partidos del club).
    const isDirectivo           = (role === 'directivo');
    // Detectar si se seleccionó una entidad individual del desplegable
    const clubSelectEl          = document.getElementById('auth-club-select');
    const isUnderIndividual     = clubSelectEl ? clubSelectEl.value.startsWith('individual:') : false;
    // Detectar tipo de entidad seleccionado
    const entityTypeEl          = document.getElementById('auth-entity-type');
    const entityType            = entityTypeEl ? entityTypeEl.value : '';

    // ── Mostrar entity-type-container para entrenador y padre ──
    // Solo si el rol es entrenador o padre, preguntar si es para club o individual
    const entityTypeCont        = document.getElementById('entity-type-container');
    if (entityTypeCont) {
        if (isEntrenador || isParent || isDirectivo) {
            entityTypeCont.style.display = 'block';
        } else {
            entityTypeCont.style.display = 'none';
        }
    }

    // 🛡️ v830 · Quien da de alta un club o un ente acepta, en su nombre, el
    // Contrato de Encargado (club = responsable, Chronos = encargado).
    const dpaRow = document.getElementById('dpa-consent-row');
    if (dpaRow) {
        dpaRow.style.display = (isClubAdmin || isIndividual) ? 'flex' : 'none';
        if (!(isClubAdmin || isIndividual)) {
            const _dpaChk = document.getElementById('dpa-consent');
            if (_dpaChk) _dpaChk.checked = false;
        }
    }

    // No mostrar club para: club_admin (tiene su propio campo)
    // Individual: el club/entidad se selecciona del desplegable

    // Para entrenador/padre bajo individual, el selector de entidad se muestra
    // SIEMPRE que no sea club_admin o individual (que tienen su propio flujo)
    const needsClubSelect = !isClubAdmin;

    // Actualizar hint del nombre según el rol
    const nameHint = document.getElementById('individual-name-hint');
    const nameLabel = document.getElementById('individual-name-label');
    if (nameHint && nameLabel) {
        if (isIndividual) {
            nameLabel.textContent = '👤 Tu nombre (Administrador Individual)';
            nameHint.textContent = 'Este nombre será tu identificador. Ej: «Juan», «María»';
            nameHint.style.display = 'block';
        } else if (isClubAdmin) {
            nameLabel.textContent = '👤 Nombre del Administrador';
            nameHint.textContent = 'Tu nombre para identificarte en el club';
            nameHint.style.display = 'block';
        } else {
            nameLabel.textContent = '👤 Nombre';
            nameHint.style.display = 'none';
        }
    }
    // ══════════════════════════════════════════════════════════════════
    //  ⚽ v598 · EL ENTE UNIFICADO TAMBIÉN ELIGE CATEGORÍA
    //
    //  Hasta hoy el rol 'individual' NO pasaba por aquí: era "sólo
    //  administrador", así que no se le preguntaba a qué equipo entrena. Con la
    //  unificación **es entrenador**, crea partidos y necesita su pareja
    //  categoría+subcategoría como cualquier otro.
    //
    //  🔑 Y ES LO QUE HACE POSIBLE EL PUNTO 4 DEL ENCARGO. La regla de los dos
    //  equipos (`cronosPuedeLlevarEquipo`, v537) razona sobre `r.category` de
    //  cada plaza. Sin categoría en el alta no hay contra qué comparar el
    //  segundo equipo, y el candado F7/F11 no podría aplicarse nunca.
    //
    //  ⚠️ AQUÍ SE PIDE **UNA**, no dos. La segunda la añade después desde su
    //  propio panel (decisión del autor, 2026-08-21), que es el mismo camino
    //  que ya recorre el entrenador de club.
    // ══════════════════════════════════════════════════════════════════
    // ══════════════════════════════════════════════════════════════════
    //  ⚽ v685 · BAJO UN ENTE SE PREGUNTA EL EQUIPO, NO LA CATEGORÍA
    //
    //  Encargo del autor (2026-09-10, punto 3). Quien se da de alta bajo un
    //  ente elegía entre 9 categorías × 3 grupos = 27 combinaciones, de las
    //  que como mucho DOS son equipos reales de ese ente. Las otras 25 no
    //  fallaban: aterrizaban en "Otros usuarios del ente", a que alguien las
    //  corrigiera a mano con ✏️.
    //
    //  ⚠️ EL ADMINISTRADOR DEL ENTE ('individual') SIGUE ELIGIENDO CATEGORÍA.
    //  Él SÍ define equipos —es lo que hace posible el candado F7/F11 de la
    //  v598, explicado justo aquí arriba—; los que cuelgan de él, no: se
    //  apuntan a uno de los suyos.
    // ══════════════════════════════════════════════════════════════════
    const _bajoEnte     = isUnderIndividual && ['user', 'parent'].includes(role);
    const needsCategory = !_bajoEnte && ['user', 'parent', 'individual'].includes(role);
    const indTeamCont   = document.getElementById('ind-team-container');
    if (indTeamCont) indTeamCont.style.display = _bajoEnte ? 'block' : 'none';
    const indTeamEl = document.getElementById('auth-ind-team');
    if (indTeamEl && !_bajoEnte) indTeamEl.value = '';

    const clubCont       = document.getElementById('club-container');
    const newClubCont    = document.getElementById('new-club-container');
    const playerCont     = document.getElementById('player-name-container');
    const indivCont      = document.getElementById('individual-name-container');
    const catCont        = document.getElementById('category-container');
    const indOwnerCont   = document.getElementById('individual-owner-container');

    if (clubCont)      clubCont.style.display      = needsClubSelect ? 'block' : 'none';
    if (newClubCont)   newClubCont.style.display    = isClubAdmin ? 'block' : 'none';
    // Nombre del jugador: visible para padre (tanto en club como individual)
    const isParentOrUnderIndiv = isParent;
    if (playerCont)    playerCont.style.display     = isParentOrUnderIndiv ? 'block' : 'none';
    const inviteCont     = document.getElementById('invite-code-container');
    if (inviteCont)    inviteCont.style.display     = 'none'; // FIX: el entrenador asigna el código; el padre no puede elegirlo
    // Nombre y Apellidos: SIEMPRE visible para todos los roles
    if (indivCont)     indivCont.style.display      = 'block';
    // Categoría: entrenador, padre, y sub-usuarios individual
    if (catCont)       catCont.style.display        = needsCategory ? 'block' : 'none';
    // Tipo de Coordinador (F7/F11/F7&11) — v593: SÓLO como respaldo.
    // La opción elegida en el desplegable ya trae la modalidad, así que
    // preguntarla otra vez sería pedir dos veces lo mismo (y dejar abierta la
    // puerta a que las dos respuestas se contradigan). Este selector sólo
    // aparece si el rol llegó como 'coordinator' a secas y por tanto NO trae
    // modalidad: ahí sigue siendo la única forma de completarla.
    const coordTypeCont = document.getElementById('auth-coordinator-type-container');
    const _esCoord      = (role === 'coordinator');
    const _faltaTipo    = _esCoord && !_parsed.coordinatorType;
    if (coordTypeCont) coordTypeCont.style.display = _faltaTipo ? 'block' : 'none';
    const coordTypeEl = document.getElementById('auth-coordinator-type');
    if (coordTypeEl && !_faltaTipo) coordTypeEl.value = '';
    // Campo email del administrador individual: NO necesario si ya se seleccionó del desplegable
    // Solo mostrar si el usuario necesita buscar al individual manualmente
    if (indOwnerCont)  indOwnerCont.style.display   = 'none';
    const subcatEl = document.getElementById('auth-subcat');
    if (subcatEl && !needsCategory) subcatEl.value = '';

    // ── Filtrar opciones del selector de club/individual según el tipo ──
    // Aplicar el filtro de visibilidad según entityType
    if (entityTypeCont && (isEntrenador || isParent || isDirectivo) && clubSelectEl) {
        // Si no hay tipo de entidad seleccionado, mostrar todo por defecto
        // (se filtrará cuando el usuario elija Club o Individual)
        if (entityType === 'individual') {
            // Solo mostrar entidades individuales
            if (clubCont) {
                const clubLabel = document.getElementById('auth-club-label');
                const clubHint = document.getElementById('auth-club-hint');
                if (clubLabel) clubLabel.textContent = '👤 Selecciona tu Entidad Individual';
                if (clubHint) clubHint.textContent = 'Elige el ente individual configurado por el SuperAdmin.';
            }
        } else if (entityType === 'club') {
            if (clubCont) {
                const clubLabel = document.getElementById('auth-club-label');
                const clubHint = document.getElementById('auth-club-hint');
                if (clubLabel) clubLabel.textContent = '🏟️ Selecciona tu Club';
                if (clubHint) clubHint.textContent = '';
            }
        }
    } else if (isIndividual && clubCont) {
        // Para admin individual, el selector muestra solo entidades individuales
        const clubLabel = document.getElementById('auth-club-label');
        const clubHint = document.getElementById('auth-club-hint');
        if (clubLabel) clubLabel.textContent = '👤 Selecciona tu Entidad Individual';
        if (clubHint) clubHint.textContent = 'Selecciona el ente individual que el SuperAdmin configuró para ti.';
    } else if (clubCont) {
        const clubLabel = document.getElementById('auth-club-label');
        if (clubLabel) clubLabel.textContent = '🏟️ Selecciona tu Club';
    }
}

// ── Mostrar Error / Éxito ────────────────────────────────────
export function showAuthError(msg) {
    // 📴 v871 · Queda en el registro del arranque (sesion-app.js): en el iPad
    // no hay consola y el siguiente error tapa al anterior (E3, 28-11).
    try {
        if (window.cronosSesionApp && window.cronosSesionApp.diag && msg && !String(msg).startsWith('✅')) {
            window.cronosSesionApp.diag.fin('pantalla de acceso: ' + String(msg).slice(0, 120));
        }
    } catch (e) {}
    const el = document.getElementById('auth-error');
    if (el) {
        el.textContent = msg;
        el.style.color = (msg.startsWith('✅') || msg.includes('correct'))
            ? '#3fb950' : '#ff5858';
    }
}

// ── Verificación de Autorización ────────────────────────────
// SUPERADMIN_EMAILS se carga dinámicamente desde Firestore (cronos_config/superadmins)
let SUPERADMIN_EMAILS = [];

// ── Cargar lista de superadmins desde Firestore ──
let _superAdminLoaded = false;
async function loadSuperAdminEmails() {
    try {
        const fa = window._cronos_auth;
        if (!fa || !fa.db) { setTimeout(loadSuperAdminEmails, 1000); return; }
        const snap = await fa.getDoc(fa.doc(fa.db, 'cronos_config', 'superadmins'));
        if (snap.exists()) {
            const data = snap.data();
            SUPERADMIN_EMAILS = data.emails || [];
            _superAdminLoaded = true;
            // SECURITY FIX (SEC-M02): Removed log that exposed superadmin email count
            // 
        } else {
            console.warn('[Chronos] No se encontró cronos_config/superadmins en Firestore');
            _superAdminLoaded = true; // Doc no existe pero ya lo intentamos
        }
    } catch(e) {
        // Si falla por permisos (usuario no autenticado aún), reintentar tras auth
        // Permisos insuficientes = comportamiento esperado antes del login. Silencioso.
        if (e.code !== 'permission-denied' && !(e.message && e.message.includes('permission'))) {
            console.error('[Chronos] Error cargando superadmin emails:', e);
        }
    }
}
loadSuperAdminEmails();

// ── Auto-crear cronos_config/superadmins si no existe ──
// Llamado cuando un superadmin se autentica exitosamente.
// Garantiza que las reglas de Firestore puedan verificarlo vía isSuperAdminEmail().
async function _ensureSuperAdminConfig(email) {
    try {
        const fa = window._cronos_auth;
        if (!fa || !fa.db) return;

        // ⏱️ v638 · ESTA LECTURA SALÍA SIN TOKEN. En las capturas 9668/9669
        //    (testeo v637) la consola mostraba DOS veces
        //    `_ensureSuperAdminConfig error: Missing or insufficient
        //    permissions` nada más entrar el SuperAdmin.
        //
        //    🔑 No era un permiso. Se midió con el método :test de la Rules
        //    REST API: el SuperAdmin lee y escribe `cronos_config/superadmins`
        //    con claim Y sólo con su correo — las dos ramas salen ALLOW. Y el
        //    documento existe en producción con su correo dentro. La única
        //    forma de que la regla deniegue es `request.auth` NULO: la llamada
        //    sale ANTES de que el cliente de Firestore tenga el token puesto.
        //    Es la misma carrera de v568 que se arregló ahí abajo para
        //    `checkAuthorization`, y esta función se llama SIN await (fuego y
        //    olvido) justo en ese mismo instante.
        //
        //    ⚠️ Se espera el token, y si aun así deniegan se refresca A LA
        //    FUERZA y se reintenta una vez. Sin el refresco, reintentar repite
        //    la misma llamada con el mismo cliente sin token.
        const _user = (fa.auth && fa.auth.currentUser) || null;
        const _token = async (forzar) => {
            if (!_user || typeof _user.getIdToken !== 'function') return;
            try {
                await Promise.race([
                    _user.getIdToken(!!forzar),
                    new Promise((_, rej) => setTimeout(() => rej(new Error('token lento')), forzar ? 5000 : 3000)),
                ]);
            } catch (_) { /* que decida la lectura */ }
        };
        await _token(false);

        const configRef = fa.doc(fa.db, 'cronos_config', 'superadmins');
        let configSnap;
        try {
            configSnap = await fa.getDoc(configRef);
        } catch (e1) {
            const esPermisos = e1 && (e1.code === 'permission-denied' ||
                                      (e1.message || '').includes('permission'));
            if (!esPermisos) throw e1;
            console.warn('[Chronos] cronos_config/superadmins denegado (token aún sin instalar). ' +
                         'Refrescando token y reintentando…');
            await new Promise(r => setTimeout(r, 800));
            await _token(true);
            configSnap = await fa.getDoc(configRef);
        }

        if (configSnap.exists()) {
            const data = configSnap.data();
            const emails = data.emails || [];
            if (!emails.includes(email)) {
                // Añadir el email del SA actual a la lista existente
                await fa.setDoc(configRef, { emails: [...emails, email] }, { merge: true });
                // SECURITY FIX (SEC-M02): Removed log that exposed superadmin email
                // 
            }
            // Actualizar la lista local también
            SUPERADMIN_EMAILS = [...(data.emails || []), email];
            _superAdminLoaded = true;
        } else {
            // Crear el documento con el email del SA actual
            await fa.setDoc(configRef, { emails: [email] });
            SUPERADMIN_EMAILS = [email];
            _superAdminLoaded = true;
            // SECURITY FIX (SEC-M02): Removed log that exposed superadmin email
            // 
        }
    } catch (e) {
        console.warn('[Chronos] _ensureSuperAdminConfig error:', e.message);
        // Si falla por permisos, las nuevas reglas de Firestore lo solucionarán
        // tras el próximo deploy. No bloquear el login.
    }
}

// ── Reintentar carga de config tras autenticación ──
// Esto asegura que loadSuperAdminEmails y loadAccessCode
// se ejecuten DESPUÉS de que el usuario esté autenticado.
window._retryConfigLoadAfterAuth = function() {
    if (!_superAdminLoaded) loadSuperAdminEmails();
    if (typeof window._retryAccessCodeLoad === 'function') window._retryAccessCodeLoad();
};

// ════════════════════════════════════════════════════════════════════
//  v529 · UN FALLO TRANSITORIO NO PUEDE APARCARTE EN EL LOGIN
//
//  Reportado tres rondas seguidas: en el iPad, tras DESCARGAR el vídeo del
//  partido, al cerrar el reproductor la app volvía a pedir la contraseña.
//  Se descartó la ✕ (prueba A/B suya) y se descartó la memoria (v526 liberó
//  pistas, trozos y lienzo y NO bastó, ya con la versión confirmada en
//  pantalla por la insignia de v528).
//
//  🔑🔑🔑 LA SESIÓN NUNCA SE PERDÍA: SE LE APARCABA EN LA PANTALLA DE LA
//  CLAVE. Aquí había dos caminos que enseñaban el panel de acceso y se
//  rendían sin reintentar jamás:
//    · el catch final, ante un fallo de red o al agotar el tope de 4 s de la
//      lectura del documento de usuario ("Firestore no responde");
//    · el CASO 0, cuando esa lectura vuelve vacía y marcada `fromCache`.
//  Un iPad que acaba de recargar la pestaña después de exportar un vídeo es
//  justo el escenario donde esa primera lectura tarda de más. Desde fuera es
//  indistinguible de un cierre de sesión, y por eso se buscó tres veces en el
//  sitio equivocado.
//
//  Ahora se reintenta con espera creciente antes de rendirse.
//  ⚠️ SEC-M08 SIGUE EN PIE: reintentar NO es entrar. Si la verificación no
//  llega a completarse, no se entra en la app con datos parciales nunca.
// ════════════════════════════════════════════════════════════════════
const _MAX_REINTENTOS_AUTH = 3;
let _reintentosAuth = 0;

// Devuelve true si ha programado un reintento (y entonces NO hay que enseñar
// la pantalla de acceso); false si ya se agotaron y toca rendirse con mensaje.
function _programaReintentoAuth(user, motivo) {
    if (_reintentosAuth >= _MAX_REINTENTOS_AUTH) return false;
    const intento = ++_reintentosAuth;
    // Espera creciente: 1,5 s · 3 s · 6 s. Reintentar tres veces en el mismo
    // instante no es reintentar nada.
    const espera = 1500 * Math.pow(2, intento - 1);
    console.warn('[Chronos] Verificación incompleta (' + (motivo || '') + '). Reintento ' +
                 intento + '/' + _MAX_REINTENTOS_AUTH + ' en ' + espera + ' ms.');
    setTimeout(function () {
        try { checkAuthorization(user); } catch (e) {}
    }, espera);
    return true;
}

export async function checkAuthorization(user) {
    if (!user) return;
    const fa = window._cronos_auth;
    if (!fa) return;

    // ── CRÍTICO: Reintentar carga de config ahora que el usuario está autenticado ──
    if (typeof window._retryConfigLoadAfterAuth === 'function') {
        window._retryConfigLoadAfterAuth();
    }

    // Si se está añadiendo un rol, no interferir (solo si hay un usuario activo)
    // Race condition safety: si _addingRole lleva más de 30s, resetearlo
    if (window._addingRole && user) {
        const elapsed = Date.now() - _addingRoleTimestamp;
        if (elapsed > _ADDING_ROLE_TIMEOUT_MS) {
            console.warn('[Chronos] _addingRole estancado (' + Math.round(elapsed/1000) + 's). Reseteando...');
            window._addingRole = false;
            _addingRoleTimestamp = 0;
        } else {
            return;
        }
    }

    try {
        // ── Leer SOLO el documento principal (por uid) ─────────
        // Esto siempre está permitido por la regla: request.auth.uid == userId
        // PERO si las reglas están rotas (por documento inexistente en isSuperAdminEmail),
        // puede fallar con permission-denied. En ese caso, reintentar una vez.
        const ref  = fa.doc(fa.db, 'users', user.uid);

        // ══════════════════════════════════════════════════════════════
        //  📴 v871 · SIN RED, EN LA APP INSTALADA: EL PERFIL LOCAL
        // ══════════════════════════════════════════════════════════════
        //  E3 (28-11, testeo v870): reabierta sin red, la sesión seguía viva
        //  pero la lectura de abajo agotaba su tope de 4 s (Firestore tarda
        //  más en darse por desconectado y caer a su caché), tres reintentos
        //  y PANTALLA DE ACCESO con la sesión abierta.
        //  Decisión del titular (28-11): en la app instalada y sin red se entra
        //  con el perfil local —caché de Firestore o copia propia verificada
        //  en las últimas 12 h (sesion-app.js)— y se revalida contra el
        //  servidor al volver la red (firebase-init.js, `online`).
        //  ⚠️ SEC-M08 se mantiene donde importa: nunca con datos que no hayan
        //  sido verificados en el servidor; ni en el navegador; ni el SA.
        const _SAPP = window.cronosSesionApp;
        const _enApp = !!(_SAPP && typeof _SAPP.esAppInstalada === 'function' &&
                          _SAPP.esAppInstalada() && !SUPERADMIN_EMAILS.includes(user.email));
        const _sinRedApp = _enApp && navigator.onLine === false;
        window._cronosArranqueSinRed = false;
        try {
            if (_SAPP && _SAPP.diag) _SAPP.diag.paso('verificar cuenta', _sinRedApp
                ? 'SIN red (app instalada): perfil local'
                : (navigator.onLine === false ? 'sin red (no es la app instalada)' : 'con red'));
        } catch (e) {}

        // ════════════════════════════════════════════════════════════════
        //  🔑🔑🔑 v568 · EL TOKEN, ANTES DE LEER. Y AL REINTENTAR, REFRESCADO.
        // ════════════════════════════════════════════════════════════════
        //  Medido en la 2ª prueba de estrés (capturas 9200/9201, 2026-08-17):
        //  `arinagazone@gmail.com` no podía entrar. Consola:
        //      "Primera lectura de usuario falló (permisos), reintentando..."
        //      "Auth verify error: FirebaseError: Missing or insufficient
        //       permissions."
        //
        //  🔑 La regla de `users/{userId}` es `allow read: if isAuth();` — no
        //  pide rol, ni club, ni nada. La ÚNICA forma de que deniegue es que
        //  `request.auth` llegue NULO: es decir, que la lectura salga ANTES de
        //  que el cliente de Firestore tenga instalado el token. No era un
        //  problema de permisos de esa cuenta; era una CARRERA.
        //
        //  ⚠️ Por qué aparece ahora y no antes: `setPersistence(auth,
        //  browserLocalPersistence)` guarda la sesión en IndexedDB POR ORIGEN, y
        //  el SDK sincroniza el estado de sesión entre TODAS las pestañas del
        //  mismo navegador. Con cinco ventanas de la app abiertas —cada una con
        //  su Firestore y su refresco de token— la ventana entre "el login
        //  resuelve" y "el token está puesto" se ensancha muchísimo. Con una
        //  sola pestaña en un PC ocioso no se ve jamás.
        //
        //  El arreglo son dos cosas, y hacen falta las dos:
        //    1. ESPERAR el token antes de la primera lectura (`getIdToken()`
        //       resuelve cuando hay uno válido). Con tope de tiempo: no puede
        //       colgar el arranque si el SDK no contesta.
        //    2. Al reintentar, FORZAR el refresco (`getIdToken(true)`). Sin
        //       esto, el reintento de v567 repetía la misma lectura con el mismo
        //       cliente sin token y volvía a fallar exactamente igual — que es
        //       justo lo que se ve en la captura: dos intentos, dos denegaciones.
        //
        //  ⚠️ SEC-M08 INTACTO: reintentar no es entrar. Si tras los intentos no
        //  hay documento, se sigue por el camino de siempre y no se accede a la
        //  app con datos parciales.
        const _conTope = (promesa, ms, mensaje) => Promise.race([
            promesa,
            new Promise((_, reject) => setTimeout(() => reject(new Error(mensaje)), ms))
        ]);

        // 1 · Calentar el token. Si falla o tarda, NO se aborta: se sigue y que
        //     decida la lectura — un token ausente aquí puede llegar en 200 ms.
        try {
            // 📴 v871 · sin red no se calienta: con el token caducado sólo
            // serviría para esperar 3 s a un servidor que no está.
            if (typeof user.getIdToken === 'function' && !_sinRedApp) {
                await _conTope(user.getIdToken(), 3000, '[Chronos] token lento');
            }
        } catch (e) {
            console.warn('[Chronos] No se pudo preparar el token antes de leer:', e && e.message);
        }

        // ⏸️ v853 · CUENTA SUSPENDIDA TEMPORALMENTE POR EL SUPERADMIN.
        //  ANTES de leer users/{uid}: con la suspensión activa las reglas ya
        //  no le dejan leerlo (isAuth() exige noSuspendido()), y caeríamos en
        //  los reintentos de permisos de abajo con un error que no explica
        //  nada. Su propia marca sí puede leerla. Ver js/shared/suspension.js.
        //  El SuperAdmin no se puede suspender: ni se consulta.
        if (!SUPERADMIN_EMAILS.includes(user.email) && window.CronosSuspension) {
            // 📴 v871 · sin red, sólo la caché (sin tope esperaba al servidor).
            const _susp = _sinRedApp
                ? await window.CronosSuspension.leerPropia(user.uid, { soloCache: true })
                : await window.CronosSuspension.leerPropia(user.uid);
            if (_susp) {
                try { await fa.signOut(fa.auth); } catch (e) { /* ya fuera */ }
                showAuthError(window.CronosSuspension.MENSAJE);
                return;
            }
            // …y desde aquí, en vivo: si el SA la suspende con la app abierta,
            // sale al momento (sin esperar al próximo inicio de sesión).
            window.CronosSuspension.vigilar(user.uid);
        }

        // 2 · Leer, y ante DENEGACIÓN refrescar el token y volver a intentarlo.
        //     Tres intentos con espera creciente (0,8 s · 1,6 s · 3,2 s).
        let snap;
        // 📴 v871 · Sin red en la app instalada: el perfil local, al instante.
        if (_sinRedApp) {
            const _loc = await _SAPP.perfilLocal(fa, ref, user.uid);
            if (!_loc) {
                showAuthError(
                    '⚠️ Sin conexión y sin datos de tu cuenta guardados en este ' +
                    'dispositivo. Conéctate a internet para entrar; no hace falta ' +
                    'volver a registrarse.'
                );
                return;
            }
            snap = _loc.snap;
            window._cronosArranqueSinRed = true;
            try { _SAPP.diag.paso('perfil', _loc.fuente); } catch (e) {}
        }
        const _ESPERAS_PERMISOS = [800, 1600, 3200];
        for (let intento = 0; !snap; intento++) {
            try {
                snap = await _conTope(
                    fa.getDoc(ref),
                    intento === 0 ? 4000 : 6000,
                    intento === 0
                        ? '[Chronos] Firestore no responde. Comprueba tu conexión.'
                        : '[Chronos] Firestore no responde tras reintento.'
                );
                break;                                   // lectura conseguida
            } catch (errLectura) {
                const _esPermisos = errLectura.code === 'permission-denied' ||
                                    (errLectura.message || '').includes('permission');
                // 📴 v871 · En la app instalada, si el servidor NO responde (red
                // que se cae, «Wi-Fi sin internet»), el perfil local antes que
                // aparcar al usuario en la pantalla de acceso con la sesión viva.
                if (!_esPermisos && _enApp) {
                    const _loc = await _SAPP.perfilLocal(fa, ref, user.uid);
                    if (_loc) {
                        snap = _loc.snap;
                        window._cronosArranqueSinRed = true;
                        try { _SAPP.diag.paso('perfil', _loc.fuente + ' (el servidor no respondió)'); } catch (e) {}
                        break;
                    }
                }
                if (!_esPermisos || intento >= _ESPERAS_PERMISOS.length) {
                    throw errLectura;   // otro error, o se agotaron los intentos
                }
                const espera = _ESPERAS_PERMISOS[intento];
                console.warn('[Chronos] Lectura de usuario denegada (token aún sin instalar). ' +
                             'Refrescando token y reintentando en ' + espera + ' ms… (' +
                             (intento + 1) + '/' + _ESPERAS_PERMISOS.length + ')');
                await new Promise(r => setTimeout(r, espera));
                // 🔑 EL REFRESCO FORZADO es lo que rompe el bucle: reintentar sin
                // él repite la misma lectura sin token y falla igual.
                try {
                    if (typeof user.getIdToken === 'function') {
                        await _conTope(user.getIdToken(true), 5000, '[Chronos] refresco de token lento');
                    }
                } catch (e) {
                    console.warn('[Chronos] Refresco de token sin éxito:', e && e.message);
                }
            }
        }

        // 📴 v871 · Perfil recién VERIFICADO en el servidor: se renueva la copia
        // local que permitirá entrar sin red las próximas 12 h (sólo la app instalada).
        if (_enApp && !window._cronosArranqueSinRed && snap && snap.exists() &&
            !(snap.metadata && snap.metadata.fromCache)) {
            try {
                _SAPP.guardaPerfil(user.uid, snap.data());
                _SAPP.diag.paso('perfil', 'servidor (copia local renovada)');
            } catch (e) {}
        }

        // Firestore ha contestado: la cuenta de reintentos vuelve a cero. Sin
        // esto, tres cortes de red a lo largo del día la dejarían agotada y el
        // siguiente arranque volvería a aparcar al usuario en el login.
        _reintentosAuth = 0;

        // ── CASO 0: sin cobertura y sin el documento en caché ───
        // 🔑🔑 Con la caché en disco de Firestore, una lectura sin red NO
        // LANZA: devuelve un snapshot vacío marcado `fromCache`. Es decir,
        // `exists()` pasa a ser false porque el documento no está cacheado en
        // este dispositivo, no porque no exista en el servidor.
        //
        // Sin esta guarda, el CASO 1 de abajo tomaba esa lectura al pie de la
        // letra: cerraba la sesión y le decía al usuario que su cuenta no está
        // registrada y que vuelva a registrarse. Es la peor forma posible de
        // fallar por quedarse sin cobertura.
        //
        // NO se entra en la app (eso sería reabrir SEC-M08): se conserva la
        // sesión y se explica qué pasa, para que baste con recuperar la red.
        if (!snap.exists() && snap.metadata && snap.metadata.fromCache) {
            console.warn('[Chronos] Sin conexión y sin datos de la cuenta en caché local.');
            // v529 · Al arrancar —y sobre todo si la pestaña se acaba de
            // recargar— esto puede ser un tropiezo de un segundo. Antes de
            // mandarle a la pantalla de la clave, se reintenta.
            if (_programaReintentoAuth(user, 'lectura vacía de caché')) return;
            showAuthError(
                '⚠️ Sin conexión y sin datos de tu cuenta guardados en este ' +
                'dispositivo. Conéctate a internet para entrar; no hace falta ' +
                'volver a registrarse.'
            );
            return;
        }

        // ── CASO 1: Documento NO existe ─────────────────────────
        if (!snap.exists()) {
            if (SUPERADMIN_EMAILS.includes(user.email)) {
                await fa.setDoc(ref, {
                    email:        user.email,
                    role:         'superadmin',
                    isAuthorized: true,
                    status:       'active',
                    createdAt:    fa.serverTimestamp(),
                    lastLogin:    fa.serverTimestamp(),
                    autoRecovered: true,
                    allRoles: [{ role: 'superadmin', clubId: null, clubName: null, isAuthorized: true }],
                });
                window._cronosCurrentUser = {
                    uid:     user.uid,
                    email:   user.email,
                    role:    'superadmin',
                    clubId:  null,
                    clubName: null,
                };
                // [Cronos-Privacy] Purga PII local del usuario anterior si cambió el uid.
                if (typeof window._purgeStaleLocalDataIfNeeded === 'function') window._purgeStaleLocalDataIfNeeded(user.uid);
                enterApp();
                return;
            }

            // ── Buscar entidad individual donde este email es el admin ──
            // Si el usuario se registra como admin individual y la entidad existe,
            // se le asocia automáticamente.
            try {
                const { collection, getDocs, query, where, setDoc, doc, updateDoc, serverTimestamp } =
                    await import('https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js');

                // Buscar entidad individual donde este email es el admin
                // Buscar en clubs (type=individual) primero, luego en individuals
                let indDoc = null;
                let indData = null;
                let indCollection = null;

                try {
                    // ══════════════════════════════════════════════════
                    //  🔒 SEC-L04 (Paso 2, 2026-08-31) · POR LO MIO, NO POR
                    //     TODA LA COLECCION
                    //
                    //  Antes era `getDocs(collection(fa.db,'clubs'))` y el
                    //  filtro se hacia en el cliente. Eso obligaba a que la
                    //  regla dejase LISTAR todos los clubes a cualquier
                    //  cuenta — y el documento lleva `adminEmail`.
                    //
                    //  🔑 UNA consulta, por `adminEmail`. El filtro original
                    //  miraba `adminEmail` **o** `email`, pero se comprobaron
                    //  los 5 documentos de `clubs` en produccion (2026-08-31):
                    //  `email` esta AUSENTE en los tres clubes y no lleva un
                    //  correo utilizable en los dos individuales, mientras que
                    //  `adminEmail` esta en los cinco. La segunda consulta no
                    //  podia devolver nada, y dejarla en la REGLA habria
                    //  averiado el `list` — ver la nota de SEC-L04 en
                    //  firestore.rules.
                    //
                    //  ⚠️ El `type === 'individual'` se sigue comprobando
                    //  AQUI, no en la consulta: anyadirlo como segundo
                    //  `where` pediria un indice compuesto que no existe.
                    // ══════════════════════════════════════════════════
                    const _s = await getDocs(query(collection(fa.db, 'clubs'),
                                                   where('adminEmail', '==', user.email)));
                    _s.forEach(d => {
                        const c = d.data();
                        if (!indDoc && c.type === 'individual') {
                            indDoc = d; indData = c; indCollection = 'clubs';
                        }
                    });
                } catch(_) {}

                if (!indDoc) {
                    try {
                        const indSnap = await getDocs(
                            query(collection(fa.db, 'individuals'), where('email', '==', user.email))
                        );
                        indSnap.forEach(d => {
                            const ind = d.data();
                            if (!indDoc) { indDoc = d; indData = ind; indCollection = 'individuals'; }
                        });
                    } catch(_) {}
                }

                if (indDoc && indData) {

                    // Crear documento de usuario como admin individual
                    // ⚠️ v534 · AQUÍ EL CORREO SE ESCRIBÍA EN LA BASE DE DATOS.
                    // Sin nombre en la entidad, el trozo anterior a la arroba
                    // acababa guardado como "Administrador Individual
                    // jose_arg027" y de ahí salía en todas las pantallas. Si no
                    // hay nombre, no se inventa uno con el correo.
                    const fullName = indData.displayName || indData.name || '';
                    const migratedData = {
                        email:           user.email,
                        role:            'individual',
                        isAuthorized:    true,
                        status:          'active',
                        displayName:     fullName ? ('Administrador Individual ' + fullName)
                                                  : 'Administrador Individual',
                        firstName:       indData.displayName || indData.name || null,
                        lastName:        null,
                        plan:            indData.plan || 'free',
                        isIndividual:    true,
                        individualEntityId: indDoc.id,
                        individualOwnerId:  indDoc.id,
                        // CRITICAL: clubId always = entityId for SuperAdmin panel compatibility
                        clubId:          indDoc.id,
                        allRoles:        [{
                            role: 'individual',
                            isAuthorized: true,
                            status: 'active',
                            individualEntityId: indDoc.id,
                            clubId: indDoc.id,
                        }],
                        approvedBySA:    true,
                        createdAt:       serverTimestamp(),
                        lastLogin:       serverTimestamp(),
                    };

                    await setDoc(doc(fa.db, 'users', user.uid), migratedData);

                    // Actualizar la entidad para marcar que ya tiene admin
                    await updateDoc(doc(fa.db, indCollection, indDoc.id), {
                        hasAdmin: true,
                        adminUid: user.uid,
                        adminEmail: user.email,
                        adminName: indData.displayName || indData.name || user.email,
                    });

                    window._cronosCurrentUser = {
                        uid:     user.uid,
                        email:   user.email,
                        role:    'individual',
                        clubId:  null,
                        clubName: null,
                    };
                    // [Cronos-Privacy] Purga PII local del usuario anterior si cambió el uid.
                    if (typeof window._purgeStaleLocalDataIfNeeded === 'function') window._purgeStaleLocalDataIfNeeded(user.uid);
                    enterApp();
                    return;
                }
            } catch(preErr) {
                console.warn('[Chronos] Error buscando entidad individual:', preErr.message);
            }

            await fa.signOut(fa.auth);
            showAuthError(
                '⚠️ Tu cuenta no está registrada en el sistema. ' +
                'Si ya te registraste y fuiste dado de baja, ' +
                'puedes volver a registrarte con el mismo email.'
            );
            return;
        }

        const data = snap.data();

        // ════════════════════════════════════════════════════════════
        // SUPERADMIN BYPASS — CRITICAL FIX
        // ────────────────────────────────────────────────────────────
        // Si el usuario es superadmin (por email en SUPERADMIN_EMAILS,
        // por custom claim role='superadmin', o por role en el documento),
        // forzamos isAuthorized=true y status='active' ANTES de que
        // los CASO 2-4 puedan bloquearlo.
        //
        // Esto resuelve el bug donde un superadmin cuyo documento en
        // Firestore tenía isAuthorized:false o status:'pending' quedaba
        // atrapado en "Acceso pendiente de aprobación".
        //
        // También auto-corregimos el documento en Firestore para
        // sincronizarlo con el estado real del superadmin.
        // ════════════════════════════════════════════════════════════
        let _isSuperAdmin = SUPERADMIN_EMAILS.includes(user.email) ||
                            data.role === 'superadmin';

        // Verificar también custom claims si están disponibles
        if (!_isSuperAdmin) {
            try {
                const _idTokenResult = await user.getIdTokenResult(true); // SECURITY FIX (SEC-M01): Force token refresh
                if (_idTokenResult && _idTokenResult.claims && _idTokenResult.claims.role === 'superadmin') {
                    _isSuperAdmin = true;
                }
            } catch(_) { /* No bloquear si falla la verificación de token */ }
        }

        if (_isSuperAdmin) {
            // Corregir el documento de Firestore si está desincronizado
            const _needsFix = !data.isAuthorized || data.status !== 'active' || data.role !== 'superadmin';
            if (_needsFix) {
                // SECURITY FIX (SEC-M02): Removed log that exposed user email in SA context
                // 
                try {
                    await fa.setDoc(ref, {
                        isAuthorized: true,
                        status: 'active',
                        role: 'superadmin',
                        lastLogin: fa.serverTimestamp(),
                    }, { merge: true });
                } catch(fixErr) {
                    console.warn('[Chronos] SuperAdmin bypass: no se pudo corregir el documento:', fixErr.message);
                }
            }
            // Forzar valores en memoria para el resto del flujo
            data.isAuthorized = true;
            data.status = 'active';
            data.role = 'superadmin';

            // Asegurar que SUPERADMIN_EMAILS incluye a este usuario
            if (!SUPERADMIN_EMAILS.includes(user.email)) {
                SUPERADMIN_EMAILS.push(user.email);
            }

            // Asegurar que cronos_config/superadmins existe y contiene este email
            _ensureSuperAdminConfig(user.email).catch(e =>
                console.warn('[Chronos] No se pudo actualizar cronos_config/superadmins:', e.message)
            );

            // SECURITY FIX (SEC-M02): Removed log that exposed superadmin email
            // 
        }
        // ═══════ FIN SUPERADMIN BYPASS ═════════════════════════════

        // ── CASO 2: Cuenta eliminada ───────────────────────────
        if (data.status === 'removed') {
            await fa.signOut(fa.auth);
            showAuthError(
                '🔄 Tu cuenta fue dada de baja. ' +
                'Puedes registrarte de nuevo con el mismo email.'
            );
            return;
        }

        // ── CASO 3: Cuenta bloqueada ───────────────────────────
        if (data.status === 'blocked') {
            await fa.signOut(fa.auth);
            showAuthError('🔒 Cuenta bloqueada. Contacta con tu administrador.');
            return;
        }

        // ── CASO 3b: Pendiente de aprobación ─────────────────────────────
        if (data.status === 'pending_club_admin' || data.status === 'pending_sa' || data.status === 'pending' || data.status === 'pending_individual') {
            // Verificar si el SA ya aprobó alguna platform_request para este usuario
            // Buscar en Firestore por userUid en lugar de por ID fijo
            try {
                const { collection, getDocs, query, where } =
                    await import('https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js');

                // Consulta simple por userUid con timeout de 8s (redes móviles lentas / QUIC)
                const _t1 = new Promise(r => setTimeout(() => r(null), 8000));
                const allUserReqs = await Promise.race([
                    getDocs(query(collection(fa.db, 'platform_requests'),
                                  where('userUid', '==', user.uid))),
                    _t1
                ]);
                if (!allUserReqs) throw new Error('[Chronos] Timeout platform_requests (pending)');

                // Filtrar los aprobados por SA en JS
                const approvedDocs = [];
                allUserReqs.forEach(d => {
                    const s = d.data().status;
                    if (s === 'sa_approved' || s === 'approved' || s === 'active') {
                        approvedDocs.push(d);
                    }
                });

                // Crear objeto iterable compatible
                const approvedSnap = {
                    empty: approvedDocs.length === 0,
                    docs: approvedDocs,
                    forEach: (fn) => approvedDocs.forEach(fn),
                };

                if (!approvedSnap.empty) {
                    // SA aprobó — activar el usuario automáticamente

                    // Encontrar la plataform_request más reciente
                    let bestReq = null;
                    approvedSnap.forEach(d => {
                        const req = d.data();
                        if (!bestReq || req.approvedAt > (bestReq.approvedAt || '')) {
                            bestReq = { id: d.id, ...req };
                        }
                    });

                    // Construir allRoles activados
                    const currentRoles = data.allRoles || [];
                    const updatedRoles = currentRoles.map(r => {
                        // Activar si coincide con alguna request aprobada
                        const matchingReq = [...approvedSnap.docs].find(d => {
                            const req = d.data();
                            return req.requestedRole === r.role &&
                                   (req.clubId || null) === (r.clubId || null) &&
                                   (req.individualOwnerId || null) === (r.individualEntityId || null);
                        });
                        if (matchingReq) {
                            const rd = matchingReq.data();
                            return { ...r, isAuthorized: true, status: 'active',
                                     clubId: rd.clubId || r.clubId || null,
                                     clubName: rd.clubName || rd.requestedClubName || r.clubName || null };
                        }
                        return r;
                    });

                    // Si ningún rol coincidió (rol no estaba en allRoles), añadirlo
                    //
                    // 🔴 v560 · POR PLAZA Y CON CATEGORÍA (captura 9062). Este
                    // `exists` comparaba rol + club SIN CATEGORÍA, así que a un
                    // entrenador con Alevín C aprobado nunca se le añadía el
                    // Regional A; y el `push` creaba el rol SIN categoría, o sea
                    // un entrenador sin equipo. Los dos defectos, en la misma
                    // rama, y persistidos con el `updateObj` de más abajo.
                    approvedSnap.forEach(d => {
                        const req = d.data();
                        const _rol = req.requestedRole;
                        const _cat = req.requestedCategory || req.category || null;
                        const _sub = req.requestedSubcategory || req.requestedSubcat || req.subcategory || null;
                        const exists = updatedRoles.some(r => {
                            if (r.role !== _rol) return false;
                            if ((r.clubId || null) !== (req.clubId || null)) return false;
                            if ((_rol !== 'user' && _rol !== 'coach') || !_cat) return true;
                            return (typeof window.cronosMismaPlaza === 'function')
                                ? window.cronosMismaPlaza(r, { role: _rol, clubId: req.clubId || null,
                                                               category: _cat, subcategory: _sub })
                                : true;
                        });
                        if (!exists) {
                            updatedRoles.push({
                                role: _rol, isAuthorized: true, status: 'active',
                                clubId: req.clubId || null,
                                clubName: req.clubName || req.requestedClubName || null,
                                category: _cat, subcategory: _sub,
                            });
                        }
                    });

                    // Actualizar el doc del usuario
                    const updateObj = {
                        status: 'active', isAuthorized: true, allRoles: updatedRoles,
                        authorizedAt: new Date().toISOString(),
                    };
                    // Si es club_admin, propagar clubId al doc raíz
                    const clubAdminRole = updatedRoles.find(r => r.role === 'club_admin' && r.isAuthorized);
                    if (clubAdminRole?.clubId) {
                        updateObj.clubId   = clubAdminRole.clubId;
                        updateObj.clubName = clubAdminRole.clubName || '';
                        updateObj.role     = 'club_admin';
                    }
                    // Si es individual (Administrador Individual), propagar individualEntityId y clubId
                    const individualRole = updatedRoles.find(r => r.role === 'individual' && r.isAuthorized);
                    if (individualRole) {
                        const _indEntityId = bestReq?.individualOwnerId || bestReq?.clubId
                            || individualRole.clubId || individualRole.individualEntityId
                            || data.individualEntityId || data.clubId || null;
                        if (_indEntityId) {
                            updateObj.clubId              = _indEntityId;
                            updateObj.individualEntityId  = _indEntityId;
                            updateObj.individualOwnerId   = _indEntityId;
                        }
                        // Actualizar la entidad individual: marcar hasAdmin=true
                        try {
                            const { doc, updateDoc } = await import('https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js');
                            if (_indEntityId) {
                                await updateDoc(doc(fa.db, 'clubs', _indEntityId), {
                                    hasAdmin: true,
                                    adminUid: user.uid,
                                    adminEmail: user.email,
                                    adminName: data.displayName || data.firstName || user.email,
                                }).catch(() => {});
                            }
                        } catch(_) {}
                    }

                    await fa.setDoc(ref, updateObj, { merge: true });

                    showAuthError('✅ Acceso aprobado. Iniciando sesión...');
                    setTimeout(() => location.reload(), 1200);
                    return;
                }
            } catch (_activErr) {
                console.warn('[Chronos] Error al verificar aprobación SA:', _activErr);
            }

            // No hay aprobación del SA todavía
            await fa.signOut(fa.auth);

            // Mensaje diferente según el rol principal y el estado
            const mainRole = data.role || (data.allRoles?.[0]?.role) || '';
            const isClubAdminOrIndiv = mainRole === 'club_admin' || mainRole === 'individual';

            const isUnderIndividual = !!(data.individualEntityId || data.individualOwnerId);
            if (data.status === 'pending_individual') {
                showAuthError('⏳ Tu solicitud está pendiente. El Administrador Individual debe revisarla y reenviarla al SuperAdmin.');
            } else if (isClubAdminOrIndiv) {
                showAuthError('⏳ Tu solicitud de registro está pendiente de aprobación por el SuperAdmin.');
            } else if (data.status === 'pending_sa') {
                showAuthError('⏳ Tu solicitud fue reenviada al SuperAdmin. Espera la confirmación.');
            } else if (isUnderIndividual) {
                showAuthError('⏳ Acceso pendiente. El Administrador Individual debe reenviar tu solicitud al SuperAdmin.');
            } else {
                showAuthError('⏳ Acceso pendiente. El administrador de tu club debe reenviar tu solicitud al SuperAdmin.');
            }
            return;
        }


        // ── CASO 3c: Rechazada ─────────────────────────────────
        // v688 · Caía en el CASO 4 y decía "Acceso pendiente de aprobación"
        // (captura 10255): nadie iba a aprobar nada, porque estaba RECHAZADA.
        // Un mensaje que promete una espera que no llega es peor que un no.
        if (data.status === 'rejected') {
            await fa.signOut(fa.auth);
            showAuthError('❌ Tu solicitud de acceso fue rechazada. ' +
                          'Si crees que es un error, habla con el administrador de tu entidad.');
            return;
        }

        // ── CASO 4: Pendiente de aprobación ────────────────────
        if (!data.isAuthorized) {
            await fa.signOut(fa.auth);
            const _isUnderIndiv2 = !!(data.individualEntityId || data.individualOwnerId);
            if (_isUnderIndiv2) {
                showAuthError(
                    '⏳ Acceso pendiente de aprobación. ' +
                    'El Administrador Individual debe confirmar tu acceso.'
                );
            } else {
                showAuthError(
                    '⏳ Acceso pendiente de aprobación. ' +
                    'El administrador de tu club debe confirmar tu acceso.'
                );
            }
            return;
        }

        // ── Obtener todos los roles desde allRoles ──────────────
        // Compatibilidad: si no existe allRoles, construir desde el documento
        let allRoles = data.allRoles || [{
            role:        data.role,
            clubId:      data.clubId      || null,
            clubName:    data.clubName    || null,
            isAuthorized: data.isAuthorized || (data.role === 'superadmin'),
            firstName:   data.firstName   || null,
            lastName:    data.lastName    || null,
            displayName: data.displayName || null,
        }];

        // CRÍTICO: Sincronizar roles autorizados entre raíz y allRoles
        // Si el usuario tiene un rol autorizado en la raíz, debe estarlo en allRoles
        // SEGURIDAD (anti-escalada multi-rol): desde el fix de reglas que
        // permite al usuario añadir roles a su propio 'allRoles', NO podemos
        // confiar en el flag 'isAuthorized' de cada entrada de 'allRoles'
        // (un atacante podría ponerlo a true por consola). Solo se considera
        // un rol REALMENTE autorizado si su clave está en _verifiedRoleKeys,
        // sembrado desde fuentes que el usuario NO puede falsificar:
        //   1. RAÍZ del doc (data.isAuthorized/role/clubId) — protegida por reglas.
        //   2. platform_requests aprobadas. ⚠️ v859: HASTA el 22-11 esto NO era
        //      cierto — cualquier miembro del club podía crearse una ya
        //      aprobada o aprobarse la suya (probado en testeo). Desde v859 el
        //      estado sólo lo cambian el SA y la Dirección del club o del ente,
        //      y la propia nace `pending*` (test_platform_requests_rules, parte 3).
        const _roleKey = (role, clubId, indivId) =>
            (role || '') + '|' + (clubId || indivId || '');
        const _verifiedRoleKeys = new Set();
        // Se pone a true solo si la consulta de verificación (platform_requests)
        // se completó. Si falla/timeout, el filtro hace FAIL-OPEN para no
        // bloquear roles legítimos ya activados en sesiones anteriores.
        let _verificationLoaded = false;
        if (data.isAuthorized && data.role) {
            _verifiedRoleKeys.add(_roleKey(data.role, data.clubId, data.individualEntityId));
        }

        // ══════════════════════════════════════════════════════════════
        // ⚠️⚠️ ESTE BLOQUE RESUCITABA LOS ROLES DADOS DE BAJA
        // ══════════════════════════════════════════════════════════════
        // Sincroniza la raíz con allRoles, y hasta aquí bien. El problema es
        // que lo hacía SIN MIRAR SI EL ROL ESTABA REVOCADO: veía la entrada
        // con isAuthorized:false, la daba por "desincronizada", la reescribía
        // a isAuthorized:true / status:'active' Y LA PERSISTÍA con setDoc.
        //
        // Efecto observado: el administrador daba de baja a un entrenador de
        // una subcategoría, la pantalla confirmaba la baja, y al cerrar sesión
        // y volver a entrar el entrenador reaparecía en su misma categoría con
        // sus roles intactos. No era que la baja no se guardara: se guardaba, y
        // el siguiente inicio de sesión la deshacía.
        //
        // 🔑 Una baja es un HECHO DELIBERADO, no una desincronización que haya
        //    que reparar. `status:'removed'` gana siempre sobre la raíz. El
        //    resto de la sincronización se mantiene igual (un rol PENDIENTE sí
        //    se activa desde la raíz, que es para lo que existía).
        // ══════════════════════════════════════════════════════════════════
        //  🛡️ v564 · ESTE BLOQUE NO PUEDE TUMBAR EL INICIO DE SESIÓN
        //
        //  Era el ÚNICO de los bloques de arranque que corría SIN `try`. Los
        //  de al lado —limpieza de huérfanos, auto-activación del SA— sí lo
        //  tienen. Consecuencia: cualquier excepción aquí abortaba el manejador
        //  de sesión entero, `window._cronosCurrentUser` no llegaba a asignarse
        //  y la aplicación quedaba VACÍA: sin categorías y sin entrenadores, en
        //  todos los paneles a la vez. Un fallo de sincronización de roles no
        //  puede costar la sesión: como mucho, que esa sincronización no se haga.
        //
        //  🔴 v758 · LA DECLARACIÓN DE _rolRevocado VA FUERA DEL `try`.
        //  v564 la metió DENTRO para que el guard pudiera cortar el bloque, y
        //  así dejó de existir para la auto-activación de más abajo, que
        //  también la usa: `ReferenceError` en cada arranque con una solicitud
        //  aprobada, tragado por su `catch` mudo. El guard ya no depende de lo
        //  que haya entre la declaración y el `if` (toma la sentencia de la
        //  declaración y el `if` por separado) y mide el ALCANCE (sección 5b).
        //
        //  ⚠️⚠️ ESTE COMENTARIO NO ESCRIBE LA MARCA LITERAL DE LA DECLARACIÓN:
        //  el guard la busca con `indexOf`, así que mencionarla aquí hacía que
        //  el corte empezara DENTRO del comentario. Ya pasó una vez.
        // ══════════════════════════════════════════════════════════════════
        const _rolRevocado = (r) => !!r && r.status === 'removed';
        try {
        if (data.isAuthorized && data.role) {
            let needsRoleSync = false;

            // ══════════════════════════════════════════════════════════════
            //  🔴🔴🔴 v564 · ESTE `find` COGÍA LA PLAZA EQUIVOCADA
            //
            //  Era `allRoles.find(r => r.role === data.role && r.clubId === data.clubId)`:
            //  rol y club, SIN CATEGORÍA. Con los dos equipos que v537 hizo
            //  legales (un F7 y un F11 en el mismo club) eso son DOS entradas
            //  `role:'user'` con el mismo clubId, así que:
            //
            //    · el `find` devolvía la PRIMERA, que no tiene por qué ser la
            //      que describe la raíz. Si la plaza de la raíz aún no estaba
            //      en `allRoles`, el `find` encontraba LA OTRA, se daba por
            //      satisfecho y **nunca la creaba**: el entrenador se quedaba
            //      sin el equipo que la raíz dice que tiene;
            //    · el `map` de abajo casaba con las DOS y activaba ambas, así
            //      que una plaza que un administrador hubiera dejado pendiente
            //      a propósito se activaba sola al entrar su dueño.
            //
            //  🔑 La plaza es (rol, club, categoría, subcategoría) para el
            //  entrenador y (rol, club) para los demás: `cronosMismaPlaza`, el
            //  mismo criterio que ya usan el panel del club y los tres
            //  deduplicadores de este fichero. Es el patrón de v540/v547.
            //
            //  ⚠️ CON UN RESPALDO IMPRESCINDIBLE: comparar en estricto crearía
            //  un duplicado cada vez que en `allRoles` hubiera una entrada
            //  ANTIGUA del mismo rol y club SIN categoría (las que describe
            //  v560). Antes esa entrada casaba y no se duplicaba nada. Así que
            //  si no hay plaza exacta se adopta esa entrada a medio escribir en
            //  lugar de añadir otra.
            //
            //  ⚠️⚠️ Y NO SE LE ESTAMPA LA CATEGORÍA DE LA RAÍZ. Hoy mismo
            //  (v562/v563) se ha medido que la raíz va desfasada con frecuencia:
            //  completar la entrada con ella escribiría el equipo equivocado.
            //  Adoptarla evita el duplicado, que es para lo que hace falta.
            // ══════════════════════════════════════════════════════════════
            const _esCoachRaiz = (data.role === 'user' || data.role === 'coach');
            const _plazaRaiz = {
                role:        data.role,
                clubId:      data.clubId || null,
                category:    _esCoachRaiz ? (data.category || data.categoryLabel || null) : null,
                subcategory: _esCoachRaiz ? (data.subcategory || null) : null,
            };
            // ⚠️ `typeof window.X` LANZA si `window` no está declarado, y los
            // guards de este proyecto ejecutan estos bloques en un sandbox SIN
            // `window` (la trampa de v553). Hay que preguntar primero por
            // `window` a secas y quedarse con la referencia.
            const _win = (typeof window !== 'undefined') ? window : undefined;
            const _slugPlaza = (v) => (_win && typeof _win.cronosTeamSlug === 'function')
                ? _win.cronosTeamSlug(v)
                : String(v == null ? '' : v).trim().toLowerCase();
            const _mismaPlazaRaiz = (r) => {
                if (!r) return false;
                if (_win && typeof _win.cronosMismaPlaza === 'function') {
                    return _win.cronosMismaPlaza(r, _plazaRaiz);
                }
                if (String(r.role || '') !== String(_plazaRaiz.role || '')) return false;
                if (String(r.clubId || '') !== String(_plazaRaiz.clubId || '')) return false;
                if (!_esCoachRaiz) return true;
                return _slugPlaza(r.category || r.categoryLabel) === _slugPlaza(_plazaRaiz.category) &&
                       _slugPlaza(r.subcategory) === _slugPlaza(_plazaRaiz.subcategory);
            };

            // 1 · La plaza EXACTA que describe la raíz.
            let _idxPlaza = allRoles.findIndex(_mismaPlazaRaiz);
            // 2 · Respaldo (sólo entrenador): una entrada del mismo rol y club
            //     SIN categoría es esa misma plaza a medio escribir.
            if (_idxPlaza < 0 && _esCoachRaiz) {
                _idxPlaza = allRoles.findIndex(r =>
                    r &&
                    String(r.role || '') === String(data.role || '') &&
                    String(r.clubId || '') === String(data.clubId || '') &&
                    !(r.category || r.categoryLabel) && !r.subcategory);
            }
            const existingRole = _idxPlaza >= 0 ? allRoles[_idxPlaza] : null;

            // ══════════════════════════════════════════════════════════════
            //  🔴🔴🔴 v564 · LA BAJA MANDA SOBRE LA RAÍZ, TAMBIÉN AL CREAR
            //
            //  Comparar por plaza abrió un agujero que el `find` por rol+club
            //  tapaba sin querer: si la entrada REVOCADA no casa exactamente
            //  con la raíz, `existingRole` sale null y el bloque de abajo
            //  CREARÍA una plaza nueva y activa. Es decir, la baja se
            //  desharía sola por la puerta de al lado — el fallo de v477/v478
            //  otra vez, y lo cazó `test_baja_no_resucita_al_entrar.js`.
            //
            //  🔑 EL CASO REAL DEL GUARD: la raíz NO trae categoría
            //  (`{role:'user', clubId:'club1'}`) y la entrada revocada SÍ
            //  (`Alevín/C`). No hay forma de distinguirlas, y ante la duda se
            //  respeta la baja: es un hecho deliberado de un administrador.
            //
            //  Sólo bloquea cuando la raíz NO puede discriminar. Un entrenador
            //  con el Regional A de baja y el Alevín C vivo sigue pudiendo
            //  crear/activar su Alevín C con normalidad, porque ahí las dos
            //  plazas se distinguen por categoría.
            // ══════════════════════════════════════════════════════════════
            const _bajaIndistinguible = !existingRole && allRoles.some(r =>
                r && _rolRevocado(r) &&
                String(r.role || '') === String(data.role || '') &&
                String(r.clubId || '') === String(data.clubId || '') &&
                (!_esCoachRaiz || !_plazaRaiz.category || !(r.category || r.categoryLabel)));

            // ══════════════════════════════════════════════════════════════
            //  🔴🔴🔴 v582 · AQUÍ NACÍAN LOS ENTRENADORES FANTASMA
            //
            //  Medido por REST en CD DÍA (2026-08-19): 5 documentos, 7 plazas
            //  de entrenador reales… y **11 contadas**. Las cuatro de más son
            //  todas iguales y todas están en la base de datos:
            //
            //      { role:'user', clubId:'club_mqvr9m11_g9kj',
            //        category:null, subcategory:null,
            //        isAuthorized:true, status:'active' }
            //
            //  Una por cada entrenador (JOSÉ, Alberto, Bruno, Dámaso). Las
            //  escribe ESTE `push`, y las escribe otra vez en cada inicio de
            //  sesión de quien no las tenga: por eso "ya se había arreglado" y
            //  volvía.
            //
            //  🔑🔑🔑 LA RAÍZ DE ESOS CUATRO NO TIENE CATEGORÍA. Está medido:
            //  `category=undefined, subcategory=undefined` en los cinco
            //  documentos. Así que `_plazaRaiz` describe un entrenador SIN
            //  EQUIPO, y desde v564 —que hizo la comparación POR PLAZA, y bien—
            //  esa descripción ya no casa con ninguna plaza de verdad
            //  ('cadete/B', 'prebenjamin/A'…). `existingRole` sale null y este
            //  bloque concluye que falta un rol y lo CREA.
            //
            //  🔑 LA REGLA QUE FALTABA, y que cierra esto de raíz: **una raíz
            //  sin categoría no describe un equipo**. Si la persona YA tiene
            //  una plaza de entrenador viva en ese club, la raíz es lo que
            //  siempre fue —un campo de compatibilidad, desfasado con
            //  frecuencia (v562/v563)— y no la prueba de un equipo nuevo.
            //  Crear una plaza desde ahí es INVENTARLE una asignación.
            //
            //  ⚠️ NO se toca el caso legítimo: quien no tiene NINGUNA plaza de
            //  entrenador sí estrena la suya desde la raíz (es lo que hace
            //  visible a un entrenador recién aprobado, aunque sea en el bloque
            //  "sin categoría"). Lo que se prohíbe es añadir una plaza vacía a
            //  quien ya tiene equipo.
            //
            //  ⚠️⚠️ ESTO NO BORRA LAS CUATRO QUE YA EXISTEN. Deja de fabricar
            //  más; que las viejas dejen de contar y de pintarse es cosa del
            //  recuento (cronosPlazasOcupadas) y del árbol (v581). Borrar datos
            //  vivos de la base es una decisión del autor, no un efecto
            //  colateral de un inicio de sesión.
            // ══════════════════════════════════════════════════════════════
            const _raizSinEquipo = _esCoachRaiz && !_plazaRaiz.category;
            const _yaLlevaEquipo = _esCoachRaiz && allRoles.some(r =>
                r &&
                String(r.role || '')   === String(data.role || '') &&
                String(r.clubId || '') === String(data.clubId || '') &&
                (r.category || r.categoryLabel) &&
                !_rolRevocado(r));
            const _raizNoDescribeEquipo = _raizSinEquipo && _yaLlevaEquipo;

            if (!existingRole && !_bajaIndistinguible && !_raizNoDescribeEquipo) {
                // 🔑 v560 · LA CATEGORÍA DE LA RAÍZ VIAJA CON EL ROL. Este push
                // creaba un rol de entrenador SIN category/subcategory, y un
                // entrenador sin categoría es un entrenador SIN EQUIPO:
                // `cronosEquiposDeEntrenador` descarta esas entradas, así que la
                // persona aparecía "desvinculada" de su equipo (captura 9062).
                // El dato existe en la raíz del documento; sólo había que
                // copiarlo. Sólo para el rol de entrenador: a un padre o a un
                // director la categoría no le pertenece.
                const _esCoach = (data.role === 'user' || data.role === 'coach');
                allRoles.push({
                    role: data.role,
                    clubId: data.clubId || null,
                    clubName: data.clubName || '',
                    isAuthorized: true,
                    status: 'active',
                    category:    _esCoach ? (data.category || data.categoryLabel || null) : null,
                    subcategory: _esCoach ? (data.subcategory || null) : null,
                });
                needsRoleSync = true;
            } else if (existingRole && !existingRole.isAuthorized && !_rolRevocado(existingRole)) {
                // ⚠️ `existingRole` puede ser null aquí: es el caso en que se
                // respetó una baja indistinguible y NO se creó nada. Sin esta
                // comprobación, esa rama reventaría con un TypeError.
                // ⚠️ v564 · SE ACTIVA **ESA** PLAZA, NO TODAS LAS DEL MISMO ROL.
                // El predicado anterior (`r.role === data.role && r.clubId ===
                // data.clubId`) casaba con las DOS entradas de un entrenador con
                // dos equipos, así que entrar a la aplicación activaba también la
                // plaza que un administrador hubiera dejado pendiente a propósito.
                // Se actúa por ÍNDICE: el que ya resolvió `cronosMismaPlaza`.
                allRoles = allRoles.map((r, i) =>
                    i === _idxPlaza ? { ...r, isAuthorized: true, status: 'active' } : r
                );
                needsRoleSync = true;
            }
            if (needsRoleSync) {
                // 📴 v871 · Con el perfil LOCAL (sin red) no se escribe: al
                // volver la red subiría un allRoles viejo encima de lo que el
                // club haya cambiado entretanto. Se hará en el próximo arranque con red.
                if (!(typeof window !== 'undefined' && window._cronosArranqueSinRed)) fa.setDoc(ref, { allRoles }, { merge: true }).catch(() => {});
            }
        }
        } catch (_syncErr) {
            // Se deja constancia y se sigue: la sesión vale más que esta
            // sincronización, y `allRoles` conserva lo que ya tuviera.
            try { console.warn('[v564] Sincronización raíz↔plaza omitida:', _syncErr && _syncErr.message); } catch (_) {}
        }

        // ── Auto-activar roles aprobados por el SA ──────────────────────
        // Si hay platform_requests con status:'sa_approved' para este usuario,
        // activar el rol en allRoles aunque la actualización anterior fallara
        try {
            const { collection, getDocs, query, where } =
                await import('https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js');

            // 📴 v871 · Entrada sin red: esta consulta sólo sirve con datos del
            // servidor (con caché ya se trataba como «sin verificar»). Se omite
            // y se hará en el próximo arranque con red: 8 s menos de espera.
            if (window._cronosArranqueSinRed) throw new Error('[Chronos] Sin red: se omite la auto-activación de roles');
            // Consulta simple con timeout de 8s (redes móviles lentas / QUIC)
            const _t2 = new Promise(r => setTimeout(() => r(null), 8000));
            const allReqsSnap = await Promise.race([
                getDocs(query(collection(fa.db, 'platform_requests'),
                              where('userUid', '==', user.uid))),
                _t2
            ]);
            if (!allReqsSnap) throw new Error('[Chronos] Timeout platform_requests (auto-activar)');
            const approvedReqDocs = [];
            // Sin cobertura esta consulta se resuelve contra la CACHÉ, y lo
            // normal es que devuelva vacío aunque el usuario sí tenga
            // solicitudes aprobadas. Darla por buena filtraría todos sus roles
            // secundarios más abajo. Un resultado de caché cuenta como
            // "verificación NO disponible", que es justo el FAIL-OPEN que este
            // código ya contempla para timeouts y cortes de red.
            _verificationLoaded = !(allReqsSnap.metadata && allReqsSnap.metadata.fromCache);
            allReqsSnap.forEach(d => {
                const s = d.data().status;
                if (s === 'sa_approved' || s === 'approved' || s === 'active') approvedReqDocs.push(d);
            });
            const approvedReqs = {
                empty: approvedReqDocs.length === 0,
                docs: approvedReqDocs,
                forEach: (fn) => approvedReqDocs.forEach(fn),
            };

            if (!approvedReqs.empty) {
                let needsUpdate = false;
                const updatedAllRoles = [...allRoles];

                approvedReqs.forEach(reqDoc => {
                    const req = reqDoc.data();
                    const role = req.requestedRole;
                    const clubId = req.clubId || null;
                    const clubName = req.clubName || req.requestedClubName || null;
                    const indivEntityId = req.individualOwnerId || null;
                    // Rol respaldado por platform_request aprobada por el SA → verificado.
                    _verifiedRoleKeys.add(_roleKey(role, clubId, indivEntityId));

                    // ══════════════════════════════════════════════════════
                    //  🔴 v560 · POR PLAZA, NO POR ROL (captura 9062)
                    //
                    //  Esto buscaba por rol + club + entidad, SIN CATEGORÍA. Con
                    //  dos equipos en el mismo club —Alevín C y Regional A— la
                    //  solicitud aprobada del Regional casaba con la entrada del
                    //  ALEVÍN, así que:
                    //    · la plaza del Regional NO se añadía nunca (es el mismo
                    //      defecto de v540/v547/v552, ahora en el arranque);
                    //    · y si el Alevín estaba de baja, la rama de abajo
                    //      retiraba la verificación de una plaza que no era.
                    //
                    //  ⚠️ Sólo se afina cuando la solicitud TRAE categoría. Las
                    //  solicitudes antiguas no la llevan, y exigirla las dejaría
                    //  todas sin casar: ahí se mantiene el criterio de siempre.
                    // ══════════════════════════════════════════════════════
                    const reqCat = req.requestedCategory || req.category || null;
                    const reqSub = req.requestedSubcategory || req.requestedSubcat || req.subcategory || null;
                    const _esLaPlaza = (r) => {
                        if (!r) return false;
                        if (r.role !== role) return false;
                        if ((r.clubId || null) !== clubId) return false;
                        if ((r.individualEntityId || null) !== indivEntityId) return false;
                        if ((role !== 'user' && role !== 'coach') || !reqCat) return true;
                        return (typeof window.cronosMismaPlaza === 'function')
                            ? window.cronosMismaPlaza(r, { role, clubId, category: reqCat, subcategory: reqSub })
                            : true;
                    };
                    const existingIdx = updatedAllRoles.findIndex(_esLaPlaza);

                    // ⚠️⚠️ SEGUNDA VÍA DE RESURRECCIÓN, Y LA MÁS DAÑINA.
                    //    La platform_request que aprobó a esta persona en su día
                    //    queda con status 'approved' PARA SIEMPRE: nadie la
                    //    retira al darla de baja. Así que este bloque volvía a
                    //    activarle el rol en CADA inicio de sesión, y además
                    //    (más abajo) reponía la raíz a isAuthorized:true /
                    //    status:'active', deshaciendo la revocación entera.
                    //    Una baja nunca puede quedar a merced de una solicitud
                    //    antigua: si el rol está revocado, se respeta.
                    if (existingIdx !== -1 && _rolRevocado(updatedAllRoles[existingIdx])) {
                        // Rol dado de baja: ni se reactiva ni cuenta como
                        // verificado para el resto del arranque.
                        //
                        // ⚠️ v560 · PERO SÓLO SI NO LE QUEDA NINGUNA PLAZA VIVA
                        // CON ESA MISMA CLAVE. `_roleKey` es rol + club, sin
                        // categoría, así que Alevín C y Regional A la comparten:
                        // dar de baja el Alevín retiraba la verificación de las
                        // DOS y el filtro de más abajo dejaba al entrenador sin
                        // su Regional durante toda la sesión — "desaparece sola"
                        // sin que nadie hubiera tocado ese equipo.
                        const _quedaViva = updatedAllRoles.some((r, i) =>
                            i !== existingIdx && r && r.role === role &&
                            (r.clubId || null) === clubId &&
                            (r.individualEntityId || null) === indivEntityId &&
                            !_rolRevocado(r));
                        if (!_quedaViva) {
                            _verifiedRoleKeys.delete(_roleKey(role, clubId, indivEntityId));
                        }
                    } else if (existingIdx === -1) {
                        // 🔴🔴 v759 · UNA PLAZA QUE FALTA NO SE RECREA.
                        //
                        // Aquí se añadía la plaza de toda solicitud aprobada
                        // que no estuviera en allRoles. Llevaba muerta desde
                        // v564 sin que nadie lo supiera (un ReferenceError de
                        // `_rolRevocado` abortaba este forEach en su primera
                        // vuelta); v758 corrigió aquel error, la rama revivió
                        // y RECREÓ EN PRODUCCIÓN dos plazas que el admin de un
                        // club había quitado —al entrar el autor en testeo,
                        // que escribe en la misma BD—. Reparado a mano el
                        // 2026-09-24 contra el PITR del día anterior.
                        //
                        // 🔑 Sobra: el SuperAdmin escribe la plaza en el usuario
                        // ANTES de marcar la solicitud como aprobada
                        // (extras.js), así que «aprobada y sin plaza» sólo puede
                        // ser una plaza QUITADA después. Las solicitudes quedan
                        // en `sa_approved` para siempre, y `_rolRevocado` sólo
                        // protege las plazas que siguen en la lista con status
                        // 'removed', no las borradas enteras. Era también la
                        // que fabricaba la plaza «individual» gemela, sin
                        // categoría, de los entes (su solicitud no trae clubId).
                        // Guard: scripts/test_solicitud_no_resucita_plaza.js.
                    } else if (!updatedAllRoles[existingIdx].isAuthorized) {
                        // Activar el rol si estaba pendiente.
                        // 🔧 v560 · Y REPARAR la categoría si le falta. Las
                        // entradas que nacieron sin equipo (por el defecto que
                        // se corrige arriba) se recomponen solas con el dato de
                        // su propia solicitud aprobada, sin tocar las que ya la
                        // tienen: ahí manda lo que hay guardado.
                        updatedAllRoles[existingIdx] = {
                            ...updatedAllRoles[existingIdx],
                            isAuthorized: true, status: 'active',
                            clubId: clubId || updatedAllRoles[existingIdx].clubId,
                            clubName: clubName || updatedAllRoles[existingIdx].clubName,
                            category:    updatedAllRoles[existingIdx].category    || reqCat || null,
                            subcategory: updatedAllRoles[existingIdx].subcategory || reqSub || null,
                        };
                        needsUpdate = true;
                    }
                });

                if (needsUpdate) {
                    allRoles = updatedAllRoles;
                    // También actualizar clubId principal si es club_admin
                    const clubAdminRole = updatedAllRoles.find(r => r.role === 'club_admin' && r.isAuthorized);
                    // ⚠️ `isAuthorized:true` / `status:'active'` en la RAÍZ solo
                    //    si de verdad queda algún rol vivo. Escribirlo a ciegas
                    //    reabría la cuenta de alguien recién dado de baja: la
                    //    revocación marcaba la raíz, y el siguiente inicio de
                    //    sesión la reponía sin que nadie lo pidiera.
                    const _quedaAlgunRolVivo = updatedAllRoles.some(r =>
                        r && r.isAuthorized === true && !_rolRevocado(r));
                    const updateData = _quedaAlgunRolVivo
                        ? { allRoles: updatedAllRoles, isAuthorized: true, status: 'active' }
                        : { allRoles: updatedAllRoles };
                    if (clubAdminRole?.clubId && !data.clubId) {
                        updateData.clubId   = clubAdminRole.clubId;
                        updateData.clubName = clubAdminRole.clubName || data.clubName || '';
                    }
                    // Si es individual (Administrador Individual), propagar individualEntityId y clubId
                    const _indivRole2 = updatedAllRoles.find(r => r.role === 'individual' && r.isAuthorized);
                    if (_indivRole2) {
                        const _indEntId2 = _indivRole2.clubId || _indivRole2.individualEntityId
                            || data.individualEntityId || data.clubId || null;
                        if (_indEntId2) {
                            updateData.clubId              = _indEntId2;
                            updateData.individualEntityId  = _indEntId2;
                            updateData.individualOwnerId   = _indEntId2;
                        }
                        // Actualizar la entidad: marcar hasAdmin=true
                        try {
                            const { doc: _doc2, updateDoc: _updDoc2 } = await import('https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js');
                            if (_indEntId2) {
                                await _updDoc2(_doc2(fa.db, 'clubs', _indEntId2), {
                                    hasAdmin: true,
                                    adminUid: user.uid,
                                    adminEmail: user.email,
                                    adminName: data.displayName || data.firstName || user.email,
                                }).catch(() => {});
                            }
                        } catch(_) {}
                    }
                    await fa.setDoc(ref, updateData, { merge: true }).catch(() => {});
                }
            }
        } catch (_saErr) {
            // No bloquear el login si esto falla
        }

        // ── Limpiar roles huérfanos Y duplicados ────────────────────────
        try {
            const rolesWithClub = allRoles.filter(r => r.clubId && r.role !== 'superadmin');
            if (rolesWithClub.length > 0) {
                const { collection, getDocs } = await import(
                    'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js'
                );
                // 📴 v871 · Entrada sin red: con caché esta limpieza ya se omitía
                // (borraría roles legítimos); se omite antes de esperar 8 s.
                if (window._cronosArranqueSinRed) throw new Error('[Chronos] Sin red: se omite la limpieza de roles huérfanos');
                const _t3 = new Promise(r => setTimeout(() => r(null), 8000));
                const clubsSnap = await Promise.race([
                    getDocs(collection(fa.db, 'clubs')),
                    _t3
                ]);
                if (!clubsSnap) throw new Error('[Chronos] Timeout clubs (cleanup)');

                // 🔑 PÉRDIDA DE ROLES SI ESTO SE HACE CON DATOS DE CACHÉ.
                // Sin cobertura, `getDocs(clubs)` se resuelve contra la caché
                // local, que casi nunca tiene la colección entera. Los clubes
                // ausentes se tomarían por "clubes que ya no existen", el
                // filtro de abajo borraría roles legítimos y —lo peor— el
                // setDoc siguiente ESCRIBIRÍA ese allRoles recortado, que se
                // subiría en cuanto volviera la red: pérdida permanente y
                // silenciosa. Una lista incompleta no sirve para decidir qué
                // borrar, así que con datos de caché no se limpia nada.
                if (clubsSnap.metadata && clubsSnap.metadata.fromCache) {
                    throw new Error('[Chronos] Clubes desde caché: se omite la limpieza de roles huérfanos');
                }

                const validClubIds = new Set();
                clubsSnap.forEach(d => validClubIds.add(d.id));

                // 1. Filtrar clubes que ya no existen
                let cleanedRoles = allRoles.filter(r => {
                    if (!r.clubId) return true;
                    return validClubIds.has(r.clubId);
                });

                // 2. Eliminar duplicados (mismo role + clubId/individualEntityId)
                // FIX: Considerar individualEntityId además de clubId para deduplicación
                // ⚠️ v554 · TERCER deduplicador con la clave sin categoría, y
                //    también PERSISTE (setDoc justo debajo). Se usa la misma
                //    clave de plaza que los otros dos: rol + club + categoría.
                //    Con la anterior, entrar a la app borraba el segundo equipo.
                //  🔴 v686 · …y la lista de "quién ocupa equipo" era ['user','coach']
                //     ESCRITA A MANO. Con el ente unificado (v598/v599) el
                //     Entrenador Administrador lleva equipos con `role:'individual'`,
                //     así que sus DOS plazas daban la misma clave y este filtro
                //     —que persiste con el `setDoc` de abajo— borraba la segunda.
                //     Ahora lee `CRONOS_ROLES_CON_EQUIPO`, la lista única.
                const _clavePlazaHuerfana = (r) => (r.role || '') + '|' +
                    (r.clubId || r.individualEntityId || '') + '|' +
                    ((window.CRONOS_ROLES_CON_EQUIPO || ['user', 'coach']).indexOf(r.role) >= 0
                        ? (typeof window.cronosTeamSlug === 'function'
                            ? window.cronosTeamSlug(String(r.category || r.categoryLabel || '') + '-' + (r.subcategory || ''))
                            : String(r.category || '').toLowerCase() + '-' + String(r.subcategory || '').toLowerCase())
                        : '');
                const seenOrphan = new Set();
                cleanedRoles = cleanedRoles.filter(r => {
                    const k = _clavePlazaHuerfana(r);
                    if (seenOrphan.has(k)) return false;
                    seenOrphan.add(k);
                    return true;
                });

                if (cleanedRoles.length !== allRoles.length) {
                    allRoles = cleanedRoles;
                    fa.setDoc(ref, { allRoles: cleanedRoles }, { merge: true }).catch(() => {});
                }
            }
        } catch (_) {}

        // Filtrar solo roles autorizados y ELIMINAR DUPLICADOS
        // (mismo role + clubId/individualEntityId puede aparecer múltiple veces por intentos de registro anteriores)
        // SEGURIDAD: un rol cuenta como autorizado si (a) es superadmin, o
        // (b) su clave está verificada (RAÍZ del doc o platform_request
        // aprobada por el SA). Esto neutraliza la auto-escalada vía edición
        // de 'allRoles[].isAuthorized' por consola, ahora que las reglas
        // permiten al usuario escribir su propio 'allRoles'.
        // FAIL-OPEN: si la verificación no pudo cargarse (timeout/red), se
        // confía en 'allRoles' para no bloquear roles legítimos.
        const allAuthorized = allRoles.filter(r =>
            r.role === 'superadmin' ||
            (r.isAuthorized && (!_verificationLoaded ||
                _verifiedRoleKeys.has(_roleKey(r.role, r.clubId, r.individualEntityId))))
        );
        // ═══════════════════════════════════════════════════════════════
        //  🔴🔴🔴 v554 · ESTA CLAVE BORRABA EL SEGUNDO EQUIPO AL ENTRAR
        //
        //  La clave era `rol|club`, SIN CATEGORÍA. Para un entrenador con dos
        //  equipos en el mismo club —Alevín C (F7) y Regional A (F11), que
        //  v537 hizo legales— **las dos entradas dan la MISMA clave**, así que
        //  la segunda se descartaba por "duplicada"… y el bloque de abajo la
        //  BORRABA DE FIRESTORE.
        //
        //  🔑 Por eso la plaza reaparecida se volvía a perder: no la borraba
        //  ningún administrador, **se la llevaba por delante el ARRANQUE DE
        //  SESIÓN de la propia víctima**. Es la lección de v477/v478 otra vez:
        //  *la baja se guardaba y el arranque la deshacía*.
        //
        //  La plaza es rol + club + categoría (`cronosMismaPlaza`). Un
        //  duplicado de verdad —dos entradas idénticas— se sigue quitando.
        // ═══════════════════════════════════════════════════════════════
        //  🔴🔴🔴 v686 · Y LA v554 SÓLO ARREGLÓ LA MITAD, SIN SABERLO.
        //
        //  Metió la categoría en la clave, sí, pero **sólo para 'user' y
        //  'coach'** — que en la v554 eran los únicos que llevaban equipo. La
        //  v598/v599 hizo entrenador al Entrenador Administrador Individual con
        //  `role:'individual'`, y para él la clave volvió a ser `rol|club` a
        //  secas: sus dos equipos daban la misma, el `setDoc` de treinta líneas
        //  más abajo se quedaba con uno, y el otro DESAPARECÍA DE FIRESTORE.
        //
        //  Medido en producción el 2026-09-10: la plaza de Prebenjamín A del
        //  autor se había perdido así, con el SuperAdmin habiéndola aprobado.
        //  El síntoma —"el SA la aprueba y su panel sigue con un equipo"— NO
        //  era del aprobar: era de su propio arranque de sesión, exactamente
        //  como en la v554 y como en v477/v478.
        //
        //  👉 La lista de quién ocupa equipo se LEE, no se repite.
        const _clavePlaza = (r) => (r.role || '') + '|' +
            (r.clubId || r.individualEntityId || '') + '|' +
            ((window.CRONOS_ROLES_CON_EQUIPO || ['user', 'coach']).indexOf(r.role) >= 0
                ? (typeof window.cronosTeamSlug === 'function'
                    ? window.cronosTeamSlug(String(r.category || r.categoryLabel || '') + '-' + (r.subcategory || ''))
                    : String(r.category || '').toLowerCase() + '-' + String(r.subcategory || '').toLowerCase())
                : '');
        const seenRoles = new Set();
        const authorizedRoles = allAuthorized.filter(r => {
            const key = _clavePlaza(r);
            if (seenRoles.has(key)) return false;
            seenRoles.add(key);
            return true;
        });

        // Si se eliminaron duplicados, guardar el allRoles limpio en Firestore
        // ⚠️ v554 · MISMA CLAVE QUE ARRIBA, Y AQUÍ ES DONDE SE PERSISTÍA.
        //    Este bloque no sólo filtraba en memoria: escribía el resultado en
        //    Firestore con el `setDoc` de abajo. Con la clave sin categoría,
        //    entrar a la aplicación BORRABA para siempre el segundo equipo del
        //    entrenador. Ahora usa la misma clave de plaza.
        const cleanAllRoles = (() => {
            const seen2 = new Set();
            return allRoles.filter(r => {
                const k = _clavePlaza(r);
                if (seen2.has(k)) return false;
                seen2.add(k);
                return true;
            });
        })();
        if (cleanAllRoles.length !== allRoles.length) {
            allRoles = cleanAllRoles;
            fa.setDoc(ref, { allRoles: cleanAllRoles }, { merge: true }).catch(() => {});
        }

        // --- FINAL SYNC TO CURRENT USER OBJECT ---
        window._cronosCurrentUser = {
            uid:         user.uid,
            email:       user.email,
            role:        data.role || (allRoles[0]?.role) || 'user',
            clubId:      data.clubId || (allRoles[0]?.clubId) || null,
            clubName:    data.clubName || (allRoles[0]?.clubName) || null,
            firstName:   data.firstName || null,
            lastName:    data.lastName || null,
            displayName: data.displayName || null,
            isAuthorized: data.isAuthorized || false,
            isIndividual: data.isIndividual || false,
            individualEntityId: data.individualEntityId || null,
            allRoles:     allRoles
        };

        // [Cronos-Privacy] Punto primario: purga PII local del usuario anterior
        // si cambió el uid, ANTES de cualquier cloudGet/syncFromCloud del entrante.
        if (typeof window._purgeStaleLocalDataIfNeeded === 'function') window._purgeStaleLocalDataIfNeeded(user.uid);

        // ── Auto-crear cronos_config/superadmins si es superadmin ──
        // Esto asegura que las reglas de Firestore siempre puedan verificar
        // al superadmin mediante isSuperAdminEmail(), incluso sin custom claims.
        if (data.role === 'superadmin' || data.role === 'admin') {
            _ensureSuperAdminConfig(user.email).catch(e =>
                console.warn('[Chronos] No se pudo crear cronos_config/superadmins:', e.message)
            );
        }

        if (authorizedRoles.length === 0) {
            if(window._CRONOS_DEBUG) console.warn('[Cronos-Auth] No authorized roles for:', user.email);
            await fa.signOut(fa.auth);
            showAuthError('⚠️ Tu cuenta no tiene roles autorizados.');
            return;
        }

        // ── Un solo rol → entrar directamente ───────────────────
        if (authorizedRoles.length === 1) {
            const r = authorizedRoles[0];
            // 🔑 SIN `await`, A PROPÓSITO. Esta es la ruta normal (un solo rol)
            // y ésta era la última línea antes de entrar en la app. `setDoc()`
            // no resuelve hasta que el SERVIDOR confirma, así que sin cobertura
            // se quedaba pendiente para siempre y `enterApp()` NO SE LLAMABA
            // NUNCA: pantalla muerta, sin ningún error en consola.
            // El sello de última conexión no vale una entrada bloqueada; el SDK
            // lo reenvía solo al recuperar la red.
            fa.setDoc(ref, { lastLogin: fa.serverTimestamp() }, { merge: true })
                .catch(e => console.warn('[Chronos] No se pudo sellar lastLogin:', e.message));

            // SECURITY FIX (SEC-002): Use full reassignment instead of property mutation
            // because _cronosCurrentUser is now wrapped in a protective Proxy
            const _curUser = window._cronosCurrentUser;
            window._cronosCurrentUser = {
                ..._curUser,
                role: r.role,
                clubId: r.clubId || null,
                clubName: r.clubName || null,
            };
            
            enterApp();
            return;
        }

        // ── Múltiples roles → mostrar selector ─────────────────
        enterApp(); // Muestra el landing de "Bienvenido" que invoca showRoleSelection

    } catch (err) {
        console.error('[Chronos] Auth verify error:', err);

        // ── ¿Es un fallo de RED o un fallo real de autorización? ──
        // Un corte de cobertura no puede costar la sesión: obligaba a volver a
        // escribir la contraseña por algo que se arregla solo al recuperar la
        // señal. Se distinguen los dos casos y sólo el segundo expulsa.
        const _msgErr = (err && err.message) || '';
        const _esDeRed = err.code === 'unavailable' ||
                         err.code === 'auth/network-request-failed' ||
                         _msgErr.includes('Firestore no responde') ||
                         _msgErr.includes('client is offline') ||
                         !navigator.onLine;

        // SECURITY FIX (SEC-M08): Removed error recovery that called enterApp().
        // If authorization fails, the user must NOT be let into the app with
        // partial/stale data. Sign out instead so they must re-authenticate.
        // ⚠️ SEC-M08 SIGUE EN PIE: aquí no se entra en la app en ningún caso.
        // Lo único que cambia es que un fallo de RED conserva la sesión de
        // Firebase para poder reintentar, en vez de destruirla.
        if (user && !_esDeRed) {
            try {
                const fa = window._cronos_auth;
                if (fa) await fa.signOut(fa.auth);
            } catch(signOutErr) {
                console.error('[Chronos] Error signing out after auth failure:', signOutErr);
            }
        }

        // 🔑🔑🔑 v529 · AQUÍ ESTABA EL DEFECTO QUE COSTÓ TRES RONDAS. Conservar
        // la sesión (arriba) no servía de nada si acto seguido se enseñaba la
        // pantalla de acceso: el usuario ve el panel de la clave y da por hecho
        // que le han echado. Mientras queden intentos, se reintenta EN SILENCIO
        // y no se le enseña nada. El return va ANTES del showAuthError a
        // propósito.
        if (user && _esDeRed && _programaReintentoAuth(user, _msgErr || 'red')) return;

        // ════════════════════════════════════════════════════════════════
        //  🔑 v570 · UN "ERROR DE PERMISOS" AQUÍ CASI NUNCA ES UN PERMISO
        // ════════════════════════════════════════════════════════════════
        //  La regla de `users/{userId}` es `allow read: if isAuth();` —lo he
        //  comprobado contra las reglas VIVAS de producción, no contra el
        //  fichero del repo—: no pide rol, ni club, ni autorización. Así que
        //  una denegación al leer el propio documento sólo puede significar
        //  UNA cosa: la lectura salió sin sesión válida.
        //
        //  Y la causa habitual de eso es tener VARIAS SESIONES de Chronos en el
        //  mismo navegador. Firebase guarda la sesión POR ORIGEN (no por
        //  pestaña, ni por ventana, ni por ventana de incógnito: todas las de
        //  incógnito comparten un único perfil), así que entrar con una segunda
        //  cuenta expulsa a la primera y las pestañas se pisan entre sí.
        //
        //  Medido en la 2ª prueba de estrés del autor: tres ventanas de
        //  incógnito con partidos abiertos y una cuarta intentando entrar. Los
        //  tres reintentos con refresco de token fallaban igual, y el mensaje
        //  le mandaba a "contactar al administrador" — que no podía hacer nada,
        //  porque no era un problema de su cuenta.
        //
        //  Decirlo bien no arregla la limitación, pero convierte media hora de
        //  callejón sin salida en un aviso accionable.
        //
        // ════════════════════════════════════════════════════════════════
        //  🔐 v720 · ⚠️⚠️ LO DE ARRIBA YA NO ES VERDAD: ESE TEXTO ERA DE v570
        //  Y LA LIMITACIÓN SE LEVANTÓ EN v638.
        // ════════════════════════════════════════════════════════════════
        //  Desde v638 la persistencia es `browserSessionPersistence`, que vive
        //  en `sessionStorage` y por tanto **es POR PESTAÑA**: dos cuentas en
        //  dos pestañas del mismo navegador ya NO se expulsan. Pero el aviso
        //  siguió diciendo «sólo se puede tener una sesión por navegador» dos
        //  años y dos versiones mayores — y es el que el autor fotografió
        //  (capturas 10438-10440) creyendo que la app se lo estaba prohibiendo.
        //
        //  🚨 UN MENSAJE DESFASADO NO ES UN DETALLE COSMÉTICO: le hizo pedir
        //  que se levantara un bloqueo que ya no existía. Lo que sí quedaba
        //  bloqueando de verdad era la purga de localStorage
        //  (`cronos_owner_uid`), que se arregla en esta misma versión.
        //
        //  Y la comprobación de abajo sigue valiendo, con otro significado: si
        //  la sesión de ESTA pestaña ya no es la que se estaba verificando, es
        //  que ha cambiado AQUÍ (otra cuenta entró en esta misma pestaña, o
        //  alguien cerró la sesión por debajo). Lo que pase en las demás
        //  pestañas no puede provocarlo.
        const _hayOtraSesion = (function () {
            try {
                const _actual = window._cronos_auth && window._cronos_auth.auth &&
                                window._cronos_auth.auth.currentUser;
                // La sesión activa ya no es la del usuario que se estaba
                // verificando. v720 · La sesión es POR PESTAÑA (v638), así que
                // esto sólo puede haber pasado EN ESTA: otra cuenta entró aquí.
                if (user && _actual && _actual.uid !== user.uid) return true;
                // O directamente ya no hay sesión: alguien la cerró por debajo.
                if (user && !_actual) return true;
            } catch (e) {}
            return false;
        })();

        const msg = _esDeRed
            ? '⚠️ Sin conexión. Tu sesión sigue abierta: vuelve a intentarlo cuando ' +
              'recuperes internet, no hace falta volver a entrar.'
            : (err.code === 'permission-denied' || _msgErr.includes('permission'))
            ? (_hayOtraSesion
                // v720 · La sesión DE ESTA PESTAÑA ha cambiado mientras se
                // verificaba. Ya NO se culpa a las demás pestañas: desde v638
                // cada una lleva su propia sesión y varias cuentas a la vez
                // son perfectamente normales.
                ? '⚠️ La sesión de esta pestaña ha cambiado mientras se ' +
                  'verificaba (se entró con otra cuenta aquí, o se cerró la ' +
                  'sesión). Vuelve a entrar en esta pestaña. Puedes tener otras ' +
                  'cuentas abiertas en otras pestañas sin problema.'
                : '⚠️ No se ha podido verificar tu sesión. Vuelve a intentarlo en ' +
                  'unos segundos; si sigue igual, recarga la página y entra de ' +
                  'nuevo. No hace falta cerrar las demás pestañas de Chronos.')
            : 'Error de verificación: ' + (_msgErr || 'Desconocido');
        showAuthError(msg);
    }
}

// v848 · `_showMultiRolePicker` (selector multi-rol) se retiró: era código
// muerto desde que su único invocador (extras.js) la buscaba con `typeof`
// desde un script clásico, sin alcance sobre este módulo. El selector de roles
// vivo es `showRoleSelection`. Ver test_role_launch_module / test_sa_cambiar_rol.

// ── Login / Registro ─────────────────────────────────────────
export async function doAuth() {
    const fa = window._cronos_auth;
    if (!fa) { showAuthError('Firebase no disponible.'); return; }

    // ⚠️ EL MODO SE RECONCILIA CON LO QUE EL USUARIO ESTÁ VIENDO.
    //    `_isLoginMode` solo cambia dentro de switchTab(), pero las pestañas
    //    la invocan desde un onclick en línea protegido con
    //    `if (typeof switchTab === 'function')`. Si alguien pulsa "Registro"
    //    antes de que el módulo termine de evaluarse, esa guarda falla en
    //    silencio: la pestaña SE VE en modo registro (el propio onclick
    //    muestra los campos) pero el estado interno sigue en login, y el envío
    //    se va por el camino de INICIAR SESIÓN con un correo que aún no
    //    existe. El formulario no avanza y no hay nada en la consola.
    //    El formulario visible manda sobre la variable.
    //    Se compara SOLO contra 'block', que es literalmente lo que escribe el
    //    onclick de la pestaña de registro. Aceptar además la cadena vacía
    //    habría sido peor que el fallo: `role-container` nace con
    //    `display:none` en línea, pero si algo la limpiara, el modo LOGIN se
    //    reinterpretaría como registro y se rompería el inicio de sesión.
    const _roleCont = document.getElementById('role-container');
    const _seVeRegistro = !!_roleCont && _roleCont.style.display === 'block';
    if (_seVeRegistro && _isLoginMode && typeof switchTab === 'function') {
        switchTab('register');
    }

    // Si hay sesión activa pero el usuario quiere entrar con OTRA cuenta (ha escrito algo), ignorar pending
    const passInp  = document.getElementById('auth-password')?.value;

    if (_isLoginMode && window._pendingAuthUser && !passInp) {
        showAuthError('⏳ Reanudando sesión...');
        const user = window._pendingAuthUser;
        // No consumimos el estado aún por si falla la autorización
        const checkFn = typeof checkAuthorization === 'function' ? checkAuthorization : window._checkAuthorization;
        if (checkFn) {
            return checkFn(user);
        }
    }

    const email    = document.getElementById('auth-email')?.value.trim();
    let password;
    let passwordConfirm;

    if (_isLoginMode) {
        password = document.getElementById('auth-password')?.value;
    } else {
        password = document.getElementById('register-password')?.value;
        passwordConfirm = document.getElementById('register-password-confirm')?.value;
    }

    if (!email || !password) {
        showAuthError('Introduce email y contraseña.'); return;
    }

    showAuthError('⏳ Conectando…');

    try {
        // ═══════════════════════════════════════════════════════
        // LOGIN
        // ═══════════════════════════════════════════════════════
        if (_isLoginMode) {
            window._addingRole = false; // Desbloquear por si acaso
            _addingRoleTimestamp = 0;
            window._loginThisSession = true;
            // Timeout de 6s: si Firebase Auth no responde, mostrar error claro
            const _signInTimer = setTimeout(() => {
                showAuthError('⏳ Conectando… (puede tardar unos segundos)');
            }, 2000);
            const _signInTimeout = new Promise((_, reject) =>
                setTimeout(() => reject(new Error(
                    'La conexión tardó demasiado. Comprueba tu internet e inténtalo de nuevo.'
                )), 6000)
            );
            try {
                await Promise.race([
                    fa.signInWithEmailAndPassword(fa.auth, email, password),
                    _signInTimeout
                ]);
            } catch (_eLogin) {
                // 🔐 v862 · SEGUNDO FACTOR (TOTP). Con un aparato dado de alta
                // la contraseña sola no abre sesión. La espera del código va
                // FUERA del tope de 6 s de arriba: teclearlo lleva su tiempo.
                // Sin factor dado de alta esta rama no se ejecuta nunca.
                if (!(window.CronosMFA && window.CronosMFA.esReto(_eLogin))) throw _eLogin;
                clearTimeout(_signInTimer);
                showAuthError('🔐 Escribe el código de tu app de autenticación…');
                await window.CronosMFA.resolver(_eLogin, fa);
            } finally {
                clearTimeout(_signInTimer);
            }
            return; // onAuthStateChanged → checkAuthorization
        }

        // ═══════════════════════════════════════════════════════
        // REGISTRO
        // ═══════════════════════════════════════════════════════
        // 🎯 v593 · SE NORMALIZA AQUÍ, EN LA ÚNICA PUERTA DE ENTRADA. A partir
        // de esta línea `requestedRole` vale 'coordinator' como toda la vida:
        // las ~30 comparaciones que siguen, las solicitudes, las aprobaciones
        // del club y del SuperAdmin, las reglas y el recuento de plazas no se
        // enteran de que el desplegable tiene ahora tres coordinadores. La
        // modalidad viaja aparte, en `_coordType`.
        const _rawRoleValue   = document.getElementById('auth-role')?.value          || 'user';
        const _roleParsed     = (typeof window._cronosParseRoleValue === 'function')
            ? window._cronosParseRoleValue(_rawRoleValue)
            : { role: _rawRoleValue, coordinatorType: '' };
        const requestedRole   = _roleParsed.role;

        // ── RGPD: el consentimiento es obligatorio para registrarse ──
        //
        // ⚠️ NO SE PUEDE EXIGIR ALGO QUE NO SE VE. Hubo un camino —llegar por
        //    enlace de invitación con `register=true`— en el que la vista de
        //    registro se montaba a mano y #gdpr-consent-container se quedaba en
        //    `display:none`. El usuario veía este aviso en rojo pidiéndole que
        //    aceptara una casilla que no estaba renderizada por ninguna parte:
        //    un callejón sin salida.
        //    Ese camino ya está arreglado en index.html, pero la exigencia y la
        //    visibilidad tienen que ir JUNTAS pase lo que pase: si se va a
        //    bloquear por falta de consentimiento, primero se garantiza que la
        //    casilla esté a la vista.
        const gdprConsent = document.getElementById('gdpr-consent');
        if (!gdprConsent || !gdprConsent.checked) {
            // Mismo mecanismo que las pestañas y switchTab —el de producción—:
            // se muestra la casilla y se oculta el pie. Nada nuevo.
            const _cont = document.getElementById('gdpr-consent-container');
            if (_cont) {
                _cont.style.setProperty('display', 'block', 'important');
                const _pie = document.getElementById('privacy-link-footer');
                if (_pie) _pie.style.setProperty('display', 'none', 'important');
                try { _cont.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (_) {}
            }
            showAuthError('Debes aceptar la Política de Privacidad para registrarte (marca la casilla).');
            return;
        }
        // Campos de consentimiento RGPD a persistir en el documento del usuario.
        // Se inyectan en cada ruta de creación de usuario (club, individual, padre, etc.)
        // como evidencia de consentimiento explícito (Art. 7 RGPD).
        // 🛡️ v830 · La versión es la de privacy.html (2.0, 19-10-2026: modelo
        // club responsable / Chronos encargado). Antes ponía '2024-01'.
        const _gdprConsentFields = {
            gdprConsent:        true,
            gdprConsentDate:    fa.serverTimestamp(),
            gdprConsentVersion: CRONOS_PRIVACY_VERSION,
        };
        // 🛡️ v830 · Contrato de Encargado (art. 28): obligatorio para quien da
        // de alta un club (club_admin) o un ente (individual), y registrado
        // como evidencia de la aceptación en nombre del responsable.
        if (requestedRole === 'club_admin' || requestedRole === 'individual') {
            const dpaChk = document.getElementById('dpa-consent');
            if (!dpaChk || !dpaChk.checked) {
                const _row = document.getElementById('dpa-consent-row');
                if (_row) {
                    _row.style.display = 'flex';
                    try { _row.scrollIntoView({ block: 'center', behavior: 'smooth' }); } catch (_) {}
                }
                showAuthError('Para dar de alta el club o la entidad, acepta el Contrato de Encargado del Tratamiento (marca la casilla).');
                return;
            }
            _gdprConsentFields.dpaAccepted   = true;
            _gdprConsentFields.dpaAcceptedAt = fa.serverTimestamp();
            _gdprConsentFields.dpaVersion    = CRONOS_DPA_VERSION;
        }

        const _rawClubValue   = document.getElementById('auth-club-select')?.value   || null;
        // Parsear nuevo formato: "club:xxx" o "individual:xxx"
        let selectedClubId    = null;
        let selectedIndivId   = null;
        if (_rawClubValue) {
            if (_rawClubValue.startsWith('club:')) {
                selectedClubId = _rawClubValue.substring(5);
            } else if (_rawClubValue.startsWith('individual:')) {
                selectedIndivId = _rawClubValue.substring(11);
            }
        }
        const newClubName     = document.getElementById('auth-new-club-name')?.value.trim() || '';
        const reqDirectors    = parseInt(document.getElementById('auth-req-directors')?.value)    || 0;
        const reqCoordinators = parseInt(document.getElementById('auth-req-coordinators')?.value) || 0;
        const reqCoaches      = parseInt(document.getElementById('auth-req-coaches')?.value)      || 0;
        const reqParents      = parseInt(document.getElementById('auth-req-parents')?.value)      || 0;
        const firstName       = document.getElementById('auth-firstname')?.value.trim()  || '';
        const lastName        = ''; // eliminado por protección de datos — solo se usa nombre
        const playerName      = document.getElementById('auth-player-name')?.value.trim() || '';  // Nombre del jugador al que representa el padre/tutor
        // Categoría y subcategoría (solo entrenadores y padres)
        const selectedCategory = document.getElementById('auth-category')?.value || '';
        const selectedSubcat   = document.getElementById('auth-subcat')?.value   || '';
        // Tipo de Coordinador (solo rol coordinator): 'f7' | 'f11' | 'f711'.
        // v593: manda la opción del desplegable de rol; el selector suelto sólo
        // se usa si aquélla no traía modalidad (rol 'coordinator' a secas).
        const _coordType       = _roleParsed.coordinatorType ||
                                 document.getElementById('auth-coordinator-type')?.value || '';
        const inviteCode       = document.getElementById('auth-invite-code')?.value.trim().toUpperCase() || '';
        const requestedSlot    = selectedCategory
            ? (selectedSubcat ? `${selectedCategory}_${selectedSubcat}` : selectedCategory)
            : null;
        // ⚽ v685 · La modalidad del equipo, cuando el alta es bajo un ente
        //    individual ('f7' | 'f11'). Sustituye a categoría+subcategoría en
        //    ese caso: ver el bloque largo de `ind-team-container` en index.html.
        const selectedIndTeam  = document.getElementById('auth-ind-team')?.value || '';

        // ── Validaciones por rol ────────────────────────────────
        if (requestedRole === 'club_admin' && !newClubName && !selectedClubId) {
            showAuthError('⚠️ Indica el nombre de tu club o selecciona uno existente.'); return;
        }
        if (requestedRole === 'individual' && !selectedIndivId) {
            showAuthError('⚠️ Selecciona tu entidad individual del desplegable.'); return;
        }
        // Coordinador: el tipo de coordinación (F7/F11/F7&11) es obligatorio
        if (requestedRole === 'coordinator' && !_coordType) {
            showAuthError('⚠️ Selecciona el tipo de coordinación (Fútbol 7, Fútbol 11 o ambos).'); return;
        }
        // Entrenador/Padre bajo individual: deben seleccionar una entidad individual
        const _entityTypeVal = document.getElementById('auth-entity-type')?.value || '';
        if (['user', 'parent', 'directivo'].includes(requestedRole) && _entityTypeVal === 'individual' && !selectedIndivId) {
            showAuthError('⚠️ Selecciona la entidad individual a la que perteneces.'); return;
        }
        // ⚽ v685 · Y el equipo, que es lo que dirige el alta a su sitio. Se
        //    exige aquí y no sólo con `required` en el HTML: el atributo es
        //    cosmético y se salta manipulando el DOM (la lección de v548).
        if (['user', 'parent'].includes(requestedRole) && _entityTypeVal === 'individual' && !selectedIndTeam) {
            showAuthError('⚠️ Elige el equipo al que perteneces (Fútbol 7 o Fútbol 11).'); return;
        }
        // Entrenador/Padre bajo club: deben seleccionar un club
        if (['user', 'parent', 'directivo'].includes(requestedRole) && _entityTypeVal === 'club' && !selectedClubId) {
            showAuthError('⚠️ Selecciona el club al que perteneces.'); return;
        }
        // Nombre obligatorio para TODOS los roles
        if (!firstName) {
            showAuthError('⚠️ Indica tu nombre.'); return;
        }

        // ── Validaciones de contraseña ──────────────────────────
        if (password !== passwordConfirm) {
            showAuthError('❌ Las contraseñas no coinciden');
            return;
        }

        if (typeof validatePasswordStrength === 'function') {
            const valObj = validatePasswordStrength(password);
            if (!valObj.valid) {
                showAuthError('❌ Contraseña no cumple los requisitos mínimos');
                return;
            }
        }

        // ── Crear cuenta Firebase Auth ──────────────────────────
        window._addingRole = true;
        _addingRoleTimestamp = Date.now();
        let cred;
        let isAddingRole = false;

        // ⚠️ CON TIEMPO LÍMITE, igual que el login. Sin él, si Firebase Auth no
        //    contesta (red móvil, QUIC, corte a medias) este `await` se queda
        //    esperando PARA SIEMPRE: el formulario se queda en "⏳ Conectando…"
        //    sin avanzar y sin escribir NADA en la consola. El camino de inicio
        //    de sesión ya corría contra un tope de 6 s; el de registro no, y esa
        //    asimetría convertía cualquier tropiezo de red en un bloqueo mudo.
        const _altaTimer = setTimeout(() => {
            showAuthError('⏳ Creando la cuenta… (puede tardar unos segundos)');
        }, 2000);
        const _altaTimeout = new Promise((_, reject) =>
            setTimeout(() => reject(new Error(
                'El registro tardó demasiado. Comprueba tu conexión e inténtalo de nuevo.'
            )), 15000)
        );
        try {
            cred = await Promise.race([
                fa.createUserWithEmailAndPassword(fa.auth, email, password),
                _altaTimeout
            ]);
        } catch (createErr) {
            if (createErr.code === 'auth/email-already-in-use') {
                try {
                    try {
                        cred = await fa.signInWithEmailAndPassword(fa.auth, email, password);
                    } catch (_eMfa) {
                        // 🔐 v862 · segundo factor (TOTP): ver el login.
                        if (!(window.CronosMFA && window.CronosMFA.esReto(_eMfa))) throw _eMfa;
                        cred = await window.CronosMFA.resolver(_eMfa, fa);
                    }
                    isAddingRole = true;
                } catch (signInErr) {
                    window._addingRole = false;
                    window._loginThisSession = false;

                    // 🔐 v862 · el código del segundo factor se canceló o no era bueno.
                    if (window.CronosMFA && (/^cronos\/mfa-/.test(signInErr.code || '') ||
                                             signInErr.code === 'auth/invalid-verification-code')) {
                        showAuthError('⚠️ ' + window.CronosMFA.legible(signInErr));
                        return;
                    }
                    // Distinguir entre errores de contraseña y otros
                    if (signInErr.code === 'auth/wrong-password' || signInErr.code === 'auth/invalid-credential') {
                        // ⚠️ v540 · AQUÍ NO HAY NINGÚN ERROR DEL SISTEMA, y el
                        // aviso tiene que dejarlo claro: el correo ya tiene
                        // cuenta y para añadirle un rol o un segundo equipo hay
                        // que escribir SU contraseña, no una nueva. El 400 que
                        // aparece en la consola del navegador es la respuesta
                        // normal de Firebase al "este correo ya existe" — no es
                        // un fallo, es cómo se detecta el caso.
                        showAuthError(
                            '⚠️ Este correo ya tiene cuenta en Chronos. No pasa nada: ' +
                            'para añadirle el rol de "' + (requestedRole === 'user' ? 'entrenador' : requestedRole === 'parent' ? 'familiar / jugador' : requestedRole === 'director' ? 'director deportivo' : requestedRole === 'coordinator' ? 'coordinador' : requestedRole) +
                            '" hay que rellenar este mismo formulario escribiendo LA CONTRASEÑA ' +
                            'QUE YA USA esa cuenta (no una nueva). ' +
                            'Si no la recuerda, use "¿Olvidaste tu contraseña?" en la pestaña ' +
                            'de Iniciar Sesión y vuelva a intentarlo.'
                        );
                    } else if (signInErr.code === 'auth/user-not-found') {
                        showAuthError(
                            '⚠️ Esta cuenta fue eliminada. ' +
                            'Puedes registrarte de nuevo con el mismo email.'
                        );
                    } else if (signInErr.code === 'auth/too-many-requests') {
                        showAuthError(
                            '⚠️ Demasiados intentos fallidos. ' +
                            'Espera unos minutos e inténtalo de nuevo.'
                        );
                    } else {
                        showAuthError(
                            '⚠️ Este email ya está registrado. ' +
                            'Para añadir un nuevo rol, debes usar la misma contraseña con la que te registraste originalmente.'
                        );
                    }
                    return;
                }
            } else {
                throw createErr;
            }
        } finally {
            // El aviso de "puede tardar" se retira pase lo que pase, también
            // cuando el camino de arriba sale con `return`.
            clearTimeout(_altaTimer);
        }

        // ── Determinar autorización y rol final ─────────────────
        let finalRole    = requestedRole;
        let isAuthorized = false;
        // CRITICAL: When user selects an individual entity, set clubId = selectedIndivId
        // so the user is linked to the entity in the SuperAdmin panel (which queries by clubId)
        let clubId       = selectedClubId || (selectedIndivId ? selectedIndivId : null);
        let clubName     = null;
        // Si seleccionó un administrador individual en el desplegable, interceptar flujo
        let registerUnderIndividual = false;
        let individualOwnerId       = selectedIndivId || null;
        let individualOwnerEmail    = null;

        // FIX: Verificar superadmin con múltiples fuentes para evitar race condition
        // SUPERADMIN_EMAILS puede no estar cargado aún si loadSuperAdminEmails() falló.
        // Verificar también el documento de Firestore y custom claims como fallback.
        const _saEmailsCheck = SUPERADMIN_EMAILS.includes(email);
        let _saClaimCheck = false;
        if (!_saEmailsCheck && cred && cred.user) {
            try {
                const _tokenResult = await cred.user.getIdTokenResult(true); // SECURITY FIX (SEC-M01): Force token refresh
                if (_tokenResult && _tokenResult.claims && _tokenResult.claims.role === 'superadmin') {
                    _saClaimCheck = true;
                }
            } catch(_) {}
        }
        if (_saEmailsCheck || _saClaimCheck) {
            isAuthorized = true;
            finalRole = 'superadmin';
            // SECURITY FIX (SEC-M02): Removed log that exposed superadmin email and claim status
            //
        }

        // ══════════════════════════════════════════════════════════════════
        //  🛡️🛡️🛡️ v585 · UN CORREO, UNA SOLA ENTIDAD
        //
        //  REGLA DE NEGOCIO fijada por el autor (2026-08-19), y viene del
        //  reglamento de la competición: **una misma persona no puede estar en
        //  dos clubes, ni en dos entes, ni en un club y un ente a la vez.**
        //
        //  🔑 HASTA AQUÍ ERA UNA NORMA, NO UNA GARANTÍA. El sistema no lo
        //  impedía: bastaba con que alguien se registrara dos veces con el
        //  mismo correo eligiendo otra entidad. Y ese solapamiento es
        //  exactamente el que produjo los tres fallos de esta semana —el
        //  Benjamín C que desaparecía del panel (v582), las plazas contadas
        //  por el ente que no eran suyas (v583/v584) y el residuo huérfano—,
        //  porque el documento de usuario tiene UNA raíz (`role` + `clubId`) y
        //  sólo puede describir UNA pertenencia. Se convierte la norma en una
        //  comprobación, que es lo que la hace de verdad blindada.
        //
        //  DÓNDE VA: aquí, con la credencial ya resuelta pero **antes de
        //  escribir absolutamente nada** —ni el documento de usuario, ni la
        //  platform_request—. Un bloqueo a medias sería peor que no bloquear.
        //
        //  ⚠️ SE DECIDE POR `allRoles`, NO POR LA RAÍZ. La raíz va desfasada
        //  con frecuencia (medido en v562/v563/v582): usarla bloquearía altas
        //  legítimas. La raíz sólo manda si no hay `allRoles`, que es la regla
        //  de todo el proyecto.
        //
        //  ⚠️⚠️ Y UNA REFERENCIA A UNA ENTIDAD BORRADA NO BLOQUEA NADA. Se
        //  comprueba que esa otra entidad EXISTA. Sin esto, un resto de un ente
        //  eliminado —justo el estado en el que estuvo `brunoromar2012` esta
        //  misma mañana— dejaría a la persona sin poder registrarse nunca más,
        //  y encima sin poder explicarse por qué.
        //
        //  ⚠️ El SuperAdmin queda exento: no pertenece a ninguna entidad.
        // ══════════════════════════════════════════════════════════════════
        // ══════════════════════════════════════════════════════════════════
        //  🕳️ 2026-08-23 · EL AGUJERO: FUNDAR UN CLUB NO PASABA POR AQUÍ
        //
        //  La condición era `isAddingRole && clubId && …`. Al **crear una
        //  entidad nueva** todavía NO hay `clubId` —el club no existe hasta que
        //  lo aprueba el SuperAdmin—, así que la comprobación **se saltaba
        //  entera**. La regla vigilaba la puerta de entrada a un club que ya
        //  existe, pero no la de fundar uno.
        //
        //  🔑 MEDIDO EN DATOS REALES, no supuesto: damasorv@gmail.com acabó
        //  siendo **coordinador F11 de CD DÍA y administrador de ESTRELLA CF a
        //  la vez** — exactamente lo que la regla existe para impedir— y lo
        //  descubrió al chocar DESPUÉS, cuando quiso añadirse como entrenador
        //  en su propio club y el sistema le dijo que seguía perteneciendo a
        //  CD DÍA. El bloqueo llegaba un paso tarde: le dejó entrar por la
        //  puerta que no miraba nadie y le paró en la que sí.
        //
        //  ⚠️ Con `clubId` vacío, CUALQUIER ancla viva es ajena — que es
        //  justo lo que se quiere: para fundar una entidad no puedes tener
        //  plaza viva en ninguna otra. El resto de salvaguardas de v585 siguen
        //  intactas: manda `allRoles`, una entidad BORRADA no bloquea, y ante
        //  la duda NO se bloquea (fail-open).
        // ══════════════════════════════════════════════════════════════════
        const _fundaEntidadNueva = !clubId && !selectedIndivId &&
            ((requestedRole === 'club_admin' && !!newClubName) || requestedRole === 'individual');
        if (isAddingRole && (clubId || _fundaEntidadNueva) && finalRole !== 'superadmin') {
            try {
                const _m = await import('https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js');
                const _prev = await _m.getDoc(_m.doc(fa.db, 'users', cred.user.uid));
                const _d = _prev.exists() ? (_prev.data() || {}) : {};
                const _vivo = (r) => r && r.status !== 'removed' && r.status !== 'rejected';
                const _ancla = (r) => String((r && (r.clubId || r.individualEntityId || r.individualOwnerId)) || '');
                const _roles = Array.isArray(_d.allRoles) ? _d.allRoles : [];

                // ⚠️ EXPLÍCITO A PROPÓSITO. Al fundar una entidad no hay
                // destino todavía, y `String(undefined)` da 'undefined' — que
                // no casa ningún id, así que el efecto correcto salía por
                // accidente. Con el destino VACÍO se lee lo que de verdad se
                // quiere decir: sin entidad de destino, cualquier plaza viva
                // en otra entidad es ajena.
                const _destino = String(clubId || '');
                const _ajenas = new Set();
                if (_roles.length) {
                    _roles.forEach(r => {
                        if (!_vivo(r)) return;
                        const a = _ancla(r);
                        if (a && a !== _destino) _ajenas.add(a);
                    });
                } else {
                    // Sin allRoles utilizable, la raíz es lo único que hay.
                    const a = String(_d.clubId || _d.individualEntityId || _d.individualOwnerId || '');
                    if (a && a !== _destino && _d.status !== 'removed') _ajenas.add(a);
                }

                // Sólo cuentan las entidades que EXISTEN hoy.
                let _bloquea = null;
                for (const _id of _ajenas) {
                    try {
                        // 🔒 SEC-L05 (Fase 1b) · por el ESPEJO, no por `clubs`.
                        //    Aquí sólo hacen falta `name` y `type`, que el espejo
                        //    tiene. Leerlo de `clubs` obligaba a dejar esa colección
                        //    abierta a cualquier autenticado, con `adminEmail` dentro.
                        const _s = await _m.getDoc(_m.doc(fa.db, 'clubs_public', _id));
                        if (_s.exists()) {
                            const _e = _s.data() || {};
                            _bloquea = { id: _id, nombre: _e.name || _id,
                                         tipo: _e.type === 'individual' ? 'ente individual' : 'club' };
                            break;
                        }
                    } catch (_) { /* ilegible: no se bloquea por una duda */ }
                }

                if (_bloquea) {
                    try { await fa.signOut(fa.auth); } catch (_) {}
                    window._addingRole = false;
                    window._loginThisSession = false;
                    clearTimeout(_altaTimer);
                    // El texto cambia según lo que se estuviera intentando:
                    // "podrá registrarse aquí" no significa nada cuando lo que
                    // se está creando es el club, que todavía no existe.
                    showAuthError(
                        '⛔ Este correo ya pertenece a otra entidad: ' + _bloquea.tipo + ' "' +
                        _bloquea.nombre + '".\n\n' +
                        'El reglamento de la competición no permite que una misma persona esté ' +
                        'en dos clubes, ni en dos entes, ni en un club y un ente a la vez. ' +
                        'No se ha creado ni modificado nada.\n\n' +
                        (_fundaEntidadNueva
                            ? 'Para fundar una entidad nueva con este correo hay que dejar antes ' +
                              '"' + _bloquea.nombre + '": su administrador debe darle de baja. ' +
                              'También puede fundarla con otro correo.'
                            : 'Si de verdad ha cambiado de entidad, su administrador anterior debe darle ' +
                              'de baja primero; después podrá registrarse aquí con este mismo correo.')
                    );
                    return;
                }
            } catch (_e1) {
                // ⚠️ FAIL-OPEN, y a propósito: si esta comprobación no se puede
                //    hacer (sin red, permisos, tiempo agotado), NO se bloquea un
                //    alta legítima. Impedir que alguien se registre por un fallo
                //    de lectura es un daño seguro para evitar uno hipotético.
                //    Queda constancia para poder auditarlo.
                console.warn('[v585] No se pudo comprobar la exclusividad de entidad:',
                             _e1 && _e1.message);
            }
        }

        // ── Padre/tutor: guardar nombre del jugador que representa ──
        // El campo playerName se almacenará en el documento del usuario.
        // El código de plantilla lo asignará el entrenador más adelante.
        // (Se guarda como playerAlias en el documento Firestore)

        // ── Si seleccionó un administrador individual del desplegable ──
        if (selectedIndivId && !selectedClubId) {
            registerUnderIndividual = true;
            try {
                const m = await import('https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js');
                // ═══════════════════════════════════════════════════════════
                //  🔒 SEC-L05 (Fase 1b, 2026-09-22) · POR EL ESPEJO, Y SIN EL
                //  CORREO DEL DUEÑO
                //
                //  Esto leía `clubs/{id}` en claro para sacar `adminEmail`, y
                //  era LA razón de que `clubs.get` siguiera abierto a cualquier
                //  autenticado: el correo del administrador de la plataforma,
                //  servido a todo el que abre el formulario de alta.
                //
                //  🔑 Y RESULTA QUE ESE CORREO NO LO LEE NADIE. Se rastrearon
                //  sus 12 apariciones: TODAS son escrituras
                //  (`individualOwnerEmail: …`) hacia `users` y
                //  `platform_requests`. Ni un panel, ni una function, ni una
                //  notificación lo consultan — el dueño del ente encuentra sus
                //  solicitudes por `individualOwnerId`, el ID, nunca por el
                //  correo (js/admin/individual/panel.js:285,294,353,383).
                //  O sea que se estaba exponiendo un dato personal para
                //  rellenar un campo que nadie mira. Deja de pedirse: es a la
                //  vez el arreglo de seguridad y la minimización que pide el
                //  paquete de protección de datos.
                //
                //  ⚠️ `individualOwnerEmail` SE SIGUE ESCRIBIENDO donde ya se
                //  escribía, sólo que valdrá `null` salvo que el propio usuario
                //  lo teclee en el formulario. No se retiran esas escrituras
                //  aquí: el campo existe en documentos antiguos y quitarlo es
                //  una migración de datos, no un arreglo de seguridad.
                // ═══════════════════════════════════════════════════════════
                let indivSnap = await m.getDoc(m.doc(fa.db, 'clubs_public', selectedIndivId));
                let _isFromClubs = indivSnap.exists() && indivSnap.data().type === 'individual';
                if (!_isFromClubs) {
                    indivSnap = await m.getDoc(m.doc(fa.db, 'individuals', selectedIndivId));
                }
                if (indivSnap.exists()) {
                    const _indData = indivSnap.data();
                    // Del espejo NO viene correo. De `individuals` (la otra rama)
                    // sí puede venir, y ahí se respeta lo que ya había.
                    individualOwnerEmail = _indData.adminEmail || _indData.email || null;

                    // ═══ VERIFICACIÓN ROBUSTECIDA DE hasAdmin ═══
                    // El campo hasAdmin puede estar desactualizado.
                    // Si hasAdmin es false/undefined, verificar también si existen campos de admin
                    // en el documento de la entidad, o en la colección users.
                    let _entityHasAdmin = !!(_indData.hasAdmin || _indData.adminEmail || _indData.adminUid);

                    if (!_entityHasAdmin) {
                        // FALLBACK: Consultar users para verificar si hay admin individual activo
                        try {
                            // Buscar usuarios con clubId = entityId y rol individual activo
                            const usersSnap1 = await m.getDocs(m.query(
                                m.collection(fa.db, 'users'),
                                m.where('clubId', '==', selectedIndivId),
                                m.where('role', 'in', ['individual', 'admin_individual'])
                            ));
                            let _foundAdmin = false;
                            let _adminData = null;
                            usersSnap1.forEach(d => {
                                const u = d.data();
                                if (u.isAuthorized && u.status === 'active' && !u.status.includes('pending')) {
                                    _foundAdmin = true;
                                    _adminData = u;
                                }
                            });

                            // También buscar por individualEntityId
                            if (!_foundAdmin) {
                                const usersSnap2 = await m.getDocs(m.query(
                                    m.collection(fa.db, 'users'),
                                    m.where('individualEntityId', '==', selectedIndivId),
                                    m.where('role', 'in', ['individual', 'admin_individual'])
                                ));
                                usersSnap2.forEach(d => {
                                    const u = d.data();
                                    if (u.isAuthorized && u.status === 'active') {
                                        _foundAdmin = true;
                                        _adminData = u;
                                    }
                                });
                            }

                            if (_foundAdmin) {
                                _entityHasAdmin = true;
                                // CORREGIR la entidad: sincronizar hasAdmin=true
                                try {
                                    const _collection = _isFromClubs ? 'clubs' : 'individuals';
                                    await m.updateDoc(m.doc(fa.db, _collection, selectedIndivId), {
                                        hasAdmin: true,
                                        adminUid: _adminData.uid || _adminData._id || null,
                                        adminEmail: _adminData.email || null,
                                        adminName: _adminData.displayName || _adminData.firstName || null,
                                    });
                                } catch(syncErr) {
                                    console.warn('[Chronos] No se pudo corregir hasAdmin en entidad:', syncErr.message);
                                }
                                // Actualizar email del admin si lo encontramos
                                if (_adminData && !individualOwnerEmail) {
                                    individualOwnerEmail = _adminData.email || null;
                                }
                            }
                        } catch(queryErr) {
                            console.warn('[Chronos] Error consultando users para verificar admin:', queryErr.message);
                            // FIX (admin individual): la query a 'users' falla por reglas de
                            // Firestore cuando el usuario recién creado aún no tiene documento
                            // (un primer admin de una entidad con 0 usuarios). En ese caso NO
                            // podemos verificar si hay admin previo.
                            //   - Si el usuario pide ser 'individual' (Administrador Individual),
                            //     tratarlo como PRIMER admin (_entityHasAdmin = false). El control
                            //     real de duplicados lo hace el SuperAdmin al aprobar la solicitud.
                            //     Si asumiéramos true, se le degradaría a sub-rol 'parent' (bug:
                            //     aparecía como "Padre/Madre/Tutor").
                            //   - Para cualquier OTRO rol (user/parent), mantener el comportamiento
                            //     conservador (_entityHasAdmin = true) para no permitir que un
                            //     entrenador/padre se registre antes de que exista el admin.
                            if (requestedRole === 'individual') {
                                _entityHasAdmin = false;
                            } else {
                                _entityHasAdmin = true;
                            }
                        }
                    }

                    // ═══ LOGÍSTICA INDIVIDUAL ═══
                    // El orden correcto es:
                    // 1. Se crea el ente individual (SA)
                    // 2. Se registra el admin individual → SA aprueba
                    // 3. Se registra el entrenador → admin individual reenvía → SA confirma
                    // 4. Se registran los padres → admin individual reenvía → SA confirma
                    // Si no hay admin, SOLO se puede registrar como admin individual
                    if (!_entityHasAdmin && requestedRole === 'individual') {
                        // Este usuario será el Administrador Individual
                        finalRole = 'individual';
                        registerUnderIndividual = false; // No es sub-usuario
                    } else if (!_entityHasAdmin && requestedRole !== 'individual') {
                        // IMPOSIBLE registrarse como entrenador/padre si no hay admin individual
                        showAuthError('⚠️ No puedes registrarte como ' + (requestedRole === 'user' ? 'Entrenador' : requestedRole === 'directivo' ? 'Directivo / Empleado' : 'Familiar / Jugador') + ' porque este ente individual aún no tiene Administrador Individual. El Administrador Individual debe registrarse primero.');
                        await fa.signOut(fa.auth).catch(()=>{});
                        return;
                    }
                    // Si ya hay admin → el rol final es el que eligió el usuario (user/parent)
                    // registerUnderIndividual ya es true desde arriba
                }
            } catch(e) {
                console.warn('[Chronos] Error obteniendo datos del individual:', e.message);
            }
        }

        // Obtener nombre del club
        if (clubId) {
            try {
                const m = await import('https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js');
                // 🔒 SEC-L05 (Fase 1b) · sólo se quiere el NOMBRE: espejo.
                const clubSnap = await m.getDoc(m.doc(fa.db, 'clubs_public', clubId));
                if (clubSnap.exists()) {
                    clubName = clubSnap.data().name || null;
                }
            } catch(e) { /* ignorar */ }
        }

        // ── Registrar displayName para individual ───────────────
        let displayName = null;
        if (finalRole === 'individual') {
            const fullName = (firstName + ' ' + lastName).trim();
            displayName = 'Administrador Individual ' + fullName;
        }

        // ── Registro bajo Administrador Individual ─────────────────────────────
        // Interceptar ANTES de isAddingRole para manejar el flujo especial
        // registerUnderIndividual = se seleccionó una entidad individual con admin
        // GUARD (admin individual): un usuario que pide ser 'individual' (Administrador
        // Individual) NUNCA debe entrar al bloque de sub-usuario (entrenador/padre),
        // independientemente de cómo se resolviera _entityHasAdmin. Si llegara aquí con
        // registerUnderIndividual = true por una verificación fallida, se le degradaría
        // a sub-rol 'parent'. Forzamos su exclusión del flujo de sub-usuario.
        const _isUnderIndiv = registerUnderIndividual && requestedRole !== 'individual';
        if (_isUnderIndiv && cred) {
            // El sub-rol es el que el usuario eligió: 'user' (Entrenador) o 'parent' (Padre/Madre/Tutor)
            // 🏢 v810 · el Directivo / Empleado conserva su rol bajo un ente.
            const _finalSubRole = requestedRole === 'user' ? 'user' : (requestedRole === 'directivo' ? 'directivo' : 'parent');
            const _subEtiqueta  = (r, ente) => r === 'user' ? (ente ? 'Entrenador Individual' : 'Entrenador')
                                 : r === 'directivo' ? 'Directivo / Empleado'
                                 : (ente ? 'Familiar / Jugador Individual' : 'Familiar / Jugador');
            // Obtener email del individual: del desplegable o del campo manual
            let _ownerEmail = individualOwnerEmail || (document.getElementById('individual-owner-email')?.value || '').trim().toLowerCase();
            let _entityId   = individualOwnerId || null;  // ID de la entidad individual

            // Si tenemos el entity ID pero no el email, buscarlo
            if (_entityId && !_ownerEmail) {
                try {
                    const _m2 = await import('https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js');
                    // 🔒 SEC-L05 (Fase 1b) · AQUÍ SE RETIRÓ LA CONSULTA A `clubs`.
                    //    Este bloque existía SÓLO para sacar el `adminEmail` de la
                    //    entidad, y el espejo público no lo lleva a propósito: es
                    //    el dato que se está protegiendo. Como `_ownerEmail` no lo
                    //    consume nadie (ver la nota larga más arriba), no se
                    //    sustituye por nada — se deja de pedir.
                    //    La rama de `individuals` SÍ se conserva: es otra colección,
                    //    con sus propias reglas, y no es lo que cierra la Fase 1b.
                    const _entDoc = await _m2.getDoc(_m2.doc(fa.db, 'individuals', _entityId));
                    if (_entDoc.exists()) _ownerEmail = _entDoc.data().email || _entDoc.data().adminEmail || _ownerEmail;
                } catch(_) {}
            }

            if (!_ownerEmail && !_entityId) {
                showAuthError('⚠️ Selecciona una entidad individual del desplegable.');
                await fa.signOut(fa.auth).catch(()=>{});
                return;
            }
            try {
                const _m = await import('https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js');

                // Leer la entidad individual para obtener el email del admin
                // NOTA: No bloqueamos si no hay admin — el entrenador puede registrarse
                // y quedará pendiente de que el admin lo apruebe
                if (_entityId) {
                    // 🔒 SEC-L05 (Fase 1b) · el ESPEJO para la entidad de `clubs`.
                    //    De aquí sólo se necesita saber si YA HAY ADMINISTRADOR
                    //    —de eso depende si este registro entra como admin o como
                    //    sub-usuario pendiente—, y el espejo lo lleva ya derivado
                    //    de hasAdmin/adminEmail/adminUid (SEC-L05 en functions).
                    //    El correo del dueño no viene, y no hace falta.
                    let _entSnap = await _m.getDoc(_m.doc(fa.db, 'clubs_public', _entityId));
                    let _entFromClubs = _entSnap.exists() && _entSnap.data().type === 'individual';
                    if (!_entFromClubs) {
                        _entSnap = await _m.getDoc(_m.doc(fa.db, 'individuals', _entityId));
                    }
                    if (_entSnap.exists()) {
                        const _entData = _entSnap.data();
                        _ownerEmail = _entData.adminEmail || _entData.email || _ownerEmail;
                        // Si no hay admin aún, el entrenador queda en estado pending_individual
                        // El admin lo aprobará cuando se registre
                        if (!_entData.hasAdmin) {
                            console.warn('[Chronos] Entidad sin admin aún — el entrenador quedará pendiente de aprobación');
                        }
                    }
                }

                // v688 · Bajo un ente el selector de categoría está OCULTO (se
                // pregunta el equipo, `selectedIndTeam`), pero puede conservar un
                // valor de antes de cambiar el tipo de entidad. Si hay equipo
                // elegido, manda él: una categoría fantasma dejaría la plaza en
                // un equipo que el ente no tiene.
                const _cat      = selectedIndTeam ? null : (document.getElementById('auth-category')?.value || null);
                const _sub      = selectedIndTeam ? null : (document.getElementById('auth-subcat')?.value || null);
                const _catLbs   = {prebenjamin:'Prebenjamín',benjamin:'Benjamín',alevin:'Alevín',infantil:'Infantil',cadete:'Cadete',juvenil:'Juvenil',regional:'Regional',regional_fem:'Regional FEM',futurefem:'FUTureFEM',nacional:'Nacional'};
                const _catLabel = _cat ? (_catLbs[_cat]||_cat)+(_sub?' '+_sub:'') : null;
                const _disp     = (firstName && lastName) ? (firstName+' '+lastName).trim() : (firstName || email);

                // 1. Crear/actualizar documento del sub-usuario
                // Si isAddingRole → añadir rol a allRoles sin sobrescribir existentes
                // CRITICAL: clubId = _entityId so the user is linked to the entity in SuperAdmin
                // ══════════════════════════════════════════════════════════
                //  ⚽🔴 v688 · ESTE ES EL ALTA QUE DE VERDAD SE EJECUTA
                //
                //  Reporte del autor (captura 10256): el familiar aprobado
                //  caía en "Sin categoría/subcategoría asignada".
                //
                //  🔑🔑 La v685 cambió el formulario bajo un ente para
                //  preguntar el EQUIPO (F7/F11, `auth-ind-team`) en vez de la
                //  categoría… y guardó la respuesta en los caminos de alta de
                //  MÁS ABAJO. Pero este bloque intercepta ANTES a todo
                //  entrenador/familiar de un ente con administrador y termina
                //  con `return`: aquéllos no se alcanzan. Aquí se leía
                //  `auth-category`, que bajo un ente está OCULTO — o sea
                //  vacío. La plaza y la solicitud nacían sin equipo y sin
                //  modalidad, y así llegaban al SuperAdmin. Mismo patrón que
                //  la v686: la rama tocada no era la que se ejecuta.
                //
                //  Ahora la modalidad viaja en la PLAZA y en la SOLICITUD, y
                //  el administrador la traduce a su equipo al reenviar
                //  (`cronosAltaEnte.equipo`).
                // ══════════════════════════════════════════════════════════
                const _modalidadAlta = selectedIndTeam || null;
                const _newIndivRole = { role: _finalSubRole, clubId: _entityId, isAuthorized: false, status: 'pending_individual',
                             category: _cat, subcategory: _sub, categoryLabel: _catLabel, playerAlias: playerName || null,
                             individualEntityId: _entityId, requestedModality: _modalidadAlta };

                // Si ya hay una solicitud VIVA de esta misma plaza, no se crea
                // otra: los reintentos del alta la duplicaban, y borrar "la que
                // sobra" es justo lo que dejó al autor fuera (capturas
                // 10254-10255). Se sabe tras escribir la plaza, más abajo.
                let _solicitudViva = false;

                if (isAddingRole) {
                    // Leer doc existente y añadir el nuevo rol
                    const _existingSnap = await _m.getDoc(_m.doc(fa.db, 'users', cred.user.uid));
                    let _existingRoles = [];
                    if (_existingSnap.exists()) {
                        _existingRoles = _existingSnap.data().allRoles || [];
                    }
                    // ══════════════════════════════════════════════════════
                    //  v688 · QUÉ HACER SI ESA PLAZA YA EXISTE
                    //  · viva → ya es de este ente con ese rol: no se pide
                    //    nada otra vez y no se crea solicitud;
                    //  · pendiente → se le anota la modalidad elegida ahora;
                    //  · retirada/rechazada → se sustituye por la nueva.
                    //  Antes, cualquier entrada con ese rol y ente bastaba
                    //  para no añadir la nueva — también una rechazada, y la
                    //  persona se quedaba con una plaza muerta para siempre.
                    // ══════════════════════════════════════════════════════
                    const _esEsta = (r) => r && r.role === _finalSubRole &&
                        String(r.individualEntityId || r.clubId || '') === String(_entityId);
                    const _previa = _existingRoles.filter(r => _esEsta(r) && r.status !== 'removed' && r.status !== 'rejected')[0];
                    if (_previa && _previa.isAuthorized === true && _previa.status === 'active') {
                        await fa.signOut(fa.auth).catch(()=>{});
                        window._addingRole = false; window._loginThisSession = false;
                        switchTab('login');
                        showAuthError('ℹ️ Esta cuenta ya es ' + _subEtiqueta(_finalSubRole, false) +
                                      ' de esta entidad y está activa. No hace falta volver a pedirlo: entra con tu correo y contraseña.');
                        return;
                    }
                    if (_previa) {
                        _existingRoles = _existingRoles.map(r => (r === _previa && _modalidadAlta)
                            ? Object.assign({}, r, { requestedModality: _modalidadAlta }) : r);
                    } else {
                        _existingRoles = _existingRoles.filter(r => !_esEsta(r)).concat([_newIndivRole]);
                    }
                    // ¿Hay ya una solicitud pendiente de esta plaza? El propio
                    // interesado puede leer las suyas (regla `userUid`).
                    try {
                        const _mias = await _m.getDocs(_m.query(_m.collection(fa.db, 'platform_requests'),
                            _m.where('userUid', '==', cred.user.uid)));
                        _mias.forEach(pd => {
                            const p = pd.data() || {};
                            if (['pending_individual', 'pending_sa'].indexOf(p.status) >= 0 &&
                                p.requestedRole === _finalSubRole &&
                                String(p.individualOwnerId || p.clubId || '') === String(_entityId)) _solicitudViva = true;
                        });
                    } catch (_eMias) {
                        // Sin poder comprobarlo se crea: un duplicado se retira
                        // sin daño desde v688; un alta perdida, no.
                        console.warn('[Chronos] No se pudieron leer las solicitudes previas:', _eMias.message);
                    }
                    await _m.setDoc(_m.doc(fa.db, 'users', cred.user.uid), {
                        individualOwnerId: _entityId, individualOwnerEmail: _ownerEmail,
                        individualEntityId: _entityId,
                        clubId: _entityId,
                        allRoles: _existingRoles,
                    }, { merge: true });
                } else {
                    // Nuevo usuario: crear documento completo
                    // CRITICAL: clubId = _entityId so the user is linked to the entity
                    // in the SuperAdmin panel (which queries by clubId)
                    await _m.setDoc(_m.doc(fa.db, 'users', cred.user.uid), {
                        email, role: _finalSubRole, status: 'pending_individual', isAuthorized: false,
                        individualOwnerId: _entityId, individualOwnerEmail: _ownerEmail,
                        individualEntityId: _entityId,
                        requestedRole: _finalSubRole, firstName: firstName||null, lastName: lastName||null,
                        displayName: _disp, category: _cat, subcategory: _sub, categoryLabel: _catLabel,
                        playerAlias: playerName || null,
                        requestedModality: _modalidadAlta,
                        clubId: _entityId, clubName: null,
                        allRoles: [_newIndivRole],
                        createdAt: _m.serverTimestamp(),
                        ..._gdprConsentFields,
                    }, { merge: false });
                }

                // 2. Crear platform_request visible en panel Pendientes del individual
                // individualOwnerId = ID de la ENTIDAD (para que el admin pueda buscar por entity)
                // v688 · salvo que ya haya una viva de esta plaza (ver arriba).
                if (!_solicitudViva) {
                    const _prId = 'ind_reg_' + _entityId + '_' + cred.user.uid + '_' + Date.now().toString(36);
                    await _m.setDoc(_m.doc(fa.db, 'platform_requests', _prId), {
                        type: 'ind_sub_registration', status: 'pending_individual',
                        individualOwnerId: _entityId, individualOwnerEmail: _ownerEmail,
                        userUid: cred.user.uid, userEmail: email, userName: _disp,
                        requestedRole: _finalSubRole,
                        requestedRoleLabel: _subEtiqueta(_finalSubRole, true),
                        category: _cat, subcategory: _sub, categoryLabel: _catLabel,
                        // ⚽ v688 · el equipo elegido (F7/F11). Lo traduce el ente al reenviar.
                        requestedModality: _modalidadAlta,
                        playerAlias: playerName || null,
                        createdAt: new Date().toISOString(),
                    });
                }

                // 🔴 v826 · la invitación, USADA antes de cerrar sesión (invite-prefill.js).
                if (typeof window.cronosConsumirInvitacionAhora === 'function') {
                    try { await window.cronosConsumirInvitacionAhora(8000); } catch (_) {}
                }
                await fa.signOut(fa.auth).catch(()=>{});
                window._addingRole = false; window._loginThisSession = false;
                switchTab('login');
                const _subRoleLabel = _subEtiqueta(_finalSubRole, false);
                showAuthError('✅ Solicitud de "' + _subRoleLabel + '" enviada. ⏳ Pendiente de aprobación — el Administrador Individual la revisará y la reenviará al SuperAdmin. Una vez aprobada, podrás entrar con ese rol automáticamente.');
            } catch(_err) {
                await fa.signOut(fa.auth).catch(()=>{});
                showAuthError('❌ Error: ' + _err.message);
                console.error('[isUnderIndiv]', _err);
            }
            return;
        }

                if (isAddingRole) {
            // ═══════════════════════════════════════════════════
            // AÑADIR ROL A CUENTA EXISTENTE (sin queries)
            // ═══════════════════════════════════════════════════

            // 1. Leer documento principal (permitido: uid == userId)
            const primarySnap = await fa.getDoc(fa.doc(fa.db, 'users', cred.user.uid));

            // ═══════════════════════════════════════════════════════════
            //  v539 · LA REGLA DE LOS DOS EQUIPOS, YA EN LA SOLICITUD
            //
            //  🔑 AQUÍ es donde puede darse la combinación prohibida desde el
            //  formulario. Un usuario NUEVO no tiene con qué chocar; el riesgo
            //  está cuando alguien que YA existe pide un segundo equipo, que es
            //  exactamente esta rama (`isAddingRole`).
            //
            //  ⚠️ Y no se puede validar antes: hasta que no se autentica con su
            //  contraseña no hay forma de leer sus roles —las reglas no dejan
            //  leer el documento de otro—. Por eso el aviso llega aquí y no al
            //  elegir la categoría en el desplegable.
            //
            //  Se corta ANTES de escribir nada: ni documento, ni solicitud.
            // ═══════════════════════════════════════════════════════════
            if (requestedRole === 'user' && primarySnap.exists() &&
                typeof window.cronosPuedeLlevarEquipo === 'function') {
                const _rolesPrev = primarySnap.data().allRoles || [];
                const _val = window.cronosPuedeLlevarEquipo(_rolesPrev, selectedCategory, clubId);
                if (!_val.ok) {
                    window._addingRole = false;
                    try { await fa.signOut(fa.auth); } catch (_) {}
                    showAuthError('🚫 No se puede añadir ese equipo. ' + _val.motivo +
                                  ' No se ha creado ninguna solicitud.');
                    return;
                }
            }

            if (!primarySnap.exists()) {
                // El email existe en Firebase Auth pero no hay documento en Firestore
                // (fue borrado o nunca se creó). Tratar como REGISTRO NUEVO.
                window._addingRole = false;

                const newAllRoles = [{
                    role:        finalRole,
                    clubId:      clubId,
                    clubName:    clubName,
                    isAuthorized: isAuthorized,
                    firstName:   firstName || null,
                    lastName:    lastName || null,
                    displayName: displayName,
                    category:    selectedCategory || null,
                    subcategory: selectedSubcat   || null,
                }];

                const needsApproval = ['director', 'coordinator', 'user', 'parent', 'directivo'].includes(requestedRole);
                const isUnderIndiv = !!selectedIndivId;
                const userStatus = isAuthorized
                    ? 'active'
                    : (isUnderIndiv && needsApproval ? 'pending_individual'
                    : (needsApproval && clubId ? 'pending_club_admin'
                    : (needsApproval ? 'pending'
                    : (['club_admin','individual'].includes(requestedRole) ? 'pending_sa' : 'pending'))));

                const newUserData = {
                    email,
                    isAuthorized,
                    role:          finalRole,
                    clubId,
                    clubName,
                    playerAlias:   (requestedRole === 'parent') ? (playerName || null) : null,
                    inviteCode:    (requestedRole === 'parent' && inviteCode) ? inviteCode : null,
                    allRoles:      newAllRoles,
                    status:        userStatus,
                    firstName:     firstName || null,
                    createdAt:     fa.serverTimestamp(),
                    lastLogin:     fa.serverTimestamp(),
                    ..._gdprConsentFields,
                };
                if (isUnderIndiv) {
                    newUserData.individualEntityId = selectedIndivId;
                    newUserData.individualOwnerId = selectedIndivId;
                    newUserData.individualOwnerEmail = individualOwnerEmail || null;
                    newAllRoles[0].individualEntityId = selectedIndivId;
                    newAllRoles[0].status = isAuthorized ? 'active' : 'pending_individual';
                    // ⚽ v685 · La modalidad del equipo que ha elegido. Viaja EN LA
                    //    PLAZA, no suelta en la raíz, porque la unidad del proyecto
                    //    es la plaza (v540) y es la plaza la que pertenece a un
                    //    equipo. `indForwardToSA` la traduce a la categoría real
                    //    del ente cuando el administrador reenvía el alta.
                    if (selectedIndTeam) {
                        newAllRoles[0].requestedModality = selectedIndTeam;
                        newUserData.requestedModality    = selectedIndTeam;
                    }
                }

                await fa.setDoc(fa.doc(fa.db, 'users', cred.user.uid), newUserData);

                // --- VINCULACIÓN INMEDIATA (PADRES) ---
                const targetEntityId = clubId || selectedIndivId;
                if (requestedRole === 'parent' && inviteCode && targetEntityId) {
                    try {
                        const { collection, getDocs, query, where, updateDoc, doc } = await import(
                            'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js');
                        const linkSnap = await getDocs(query(
                            collection(fa.db, 'cronos_player_links'),
                            where('inviteCode', '==', inviteCode),
                            where('clubId', '==', targetEntityId)
                        ));
                        linkSnap.forEach(async d => {
                            // 🔒 v813 · sólo un vínculo SIN dueño: antes se le ponía este
                            // parentUid a TODOS los «J10» del club, de cualquier equipo.
                            if (d.data().parentUid) return;
                            await updateDoc(doc(fa.db, 'cronos_player_links', d.id), {
                                parentUid:   cred.user.uid,
                                parentEmail: email,
                                parentName:  (firstName + ' ' + lastName).trim() || email
                            });
                        });
                    } catch(e) { console.warn('[Auth] Auto-vinculación inmediata fallida:', e.message); }
                }

                // Create platform_request according to context
                if (isUnderIndiv && needsApproval) {
                    // Sub-usuario bajo entidad individual → Administrador Individual
                    const ROLE_LABELS = { user:'Entrenador Individual', parent:'Familiar / Jugador Individual', coordinator:'Coordinador', director:'Director Deportivo', directivo:'Directivo / Empleado' };
                    const reqId = 'ind_reg_' + selectedIndivId + '_' + cred.user.uid + '_' + Date.now().toString(36);
                    await fa.setDoc(fa.doc(fa.db, 'platform_requests', reqId), {
                        type: 'ind_sub_registration',
                        individualOwnerId: selectedIndivId,
                        individualOwnerEmail: individualOwnerEmail || null,
                        inviteCode: (requestedRole === 'parent' && inviteCode) ? inviteCode : null,
                        requestedEmail: email,
                        requestedName: (firstName && lastName) ? (firstName + ' ' + lastName) : '',
                        requestedRole: finalRole,
                        requestedRoleLabel: ROLE_LABELS[finalRole] || finalRole,
                        // ⚽ v685 · El equipo pedido, por modalidad. Es lo que el
                        //    administrador del ente ve en su lista de altas y lo
                        //    que `indForwardToSA` traduce a su categoría real.
                        requestedModality: selectedIndTeam || null,
                        userUid: cred.user.uid,
                        status: 'pending_individual',
                        createdAt: new Date().toISOString(),
                    });
                } else if (needsApproval && clubId) {
                    const ROLE_LABELS = { user:'Entrenador', parent:'Familiar / Jugador', coordinator:'Coordinador', director:'Director Deportivo', directivo:'Directivo / Empleado' };
                    const reqId = 'self_reg_' + cred.user.uid;
                    await fa.setDoc(fa.doc(fa.db, 'platform_requests', reqId), {
                        type: 'self_registration',
                        clubId: clubId,
                        clubName: clubName || '',
                        inviteCode: (requestedRole === 'parent' && inviteCode) ? inviteCode : null,
                        requestedEmail: email,
                        requestedName: (firstName && lastName) ? (firstName + ' ' + lastName) : '',
                        requestedRole: finalRole,
                        requestedRoleLabel: ROLE_LABELS[finalRole] || finalRole,
                        userUid: cred.user.uid,
                        status: 'pending_club_admin',
                        createdAt: new Date().toISOString(),
                    });
                } else if (['club_admin','individual'].includes(requestedRole) && !isAuthorized) {
                    const saReqId = 'self_reg_' + cred.user.uid + '_' + requestedRole;
                    // ⚠️ 2026-08-23 · CON EL NOMBRE DEL CLUB Y LAS CUOTAS.
                    //    La solicitud es lo que MANDA en el panel del
                    //    SuperAdmin (saPendingItems antepone platform_requests
                    //    al documento de usuario), y `saExtApprove` crea el
                    //    club con `r.requestedClubName`. Sin este campo la
                    //    tarjeta decía "Solicitud Directa" y aprobarla habría
                    //    creado un club LLAMADO "Solicitud Directa". El alta
                    //    desde una cuenta NUEVA sí los mandaba; ésta, la de un
                    //    correo que ya existe, no — y es la que usó el autor.
                    const _saReqData = {
                        type: 'self_registration',
                        requestedEmail: email,
                        requestedName: (firstName && lastName) ? (firstName + ' ' + lastName) : '',
                        requestedRole: finalRole,
                        requestedRoleLabel: requestedRole === 'club_admin' ? 'Administrador de Club' : 'Administrador Individual',
                        requestedClubName: (requestedRole === 'club_admin') ? (newClubName || null) : null,
                        requestedQuotas: (requestedRole === 'club_admin') ? {
                            directors: reqDirectors, coordinators: reqCoordinators,
                            coaches: reqCoaches, parents: reqParents,
                        } : null,
                        userUid: cred.user.uid,
                        status: 'pending_sa',
                        createdAt: new Date().toISOString(),
                    };
                    // CRITICAL: Include individualOwnerId and clubId for individual role
                    // so the SA approval code can link the admin to the entity
                    if (requestedRole === 'individual' && selectedIndivId) {
                        _saReqData.individualOwnerId = selectedIndivId;
                        _saReqData.clubId = selectedIndivId;
                    }
                    await fa.setDoc(fa.doc(fa.db, 'platform_requests', saReqId), _saReqData);
                }

                // Show result message
                if (!isAuthorized) {
                    // 🔴 v826 · la invitación, USADA antes de cerrar sesión (invite-prefill.js).
                    if (typeof window.cronosConsumirInvitacionAhora === 'function') {
                        try { await window.cronosConsumirInvitacionAhora(8000); } catch (_) {}
                    }
                    await fa.signOut(fa.auth);  // _addingRole sigue true durante signOut
                    window._addingRole = false;
                    window._loginThisSession = false;
                    const rl = { director:'Director Deportivo', coordinator:'Coordinador', user:'Entrenador', parent:'Familiar / Jugador', directivo:'Directivo / Empleado', club_admin:'Administrador de Club', individual:'Administrador Individual' };
                    switchTab('login');
                    if (isUnderIndiv && needsApproval) {
                        showAuthError(
                            '✅ Solicitud de "' + (rl[requestedRole] || requestedRole) +
                            '" enviada. ⏳ Pendiente de aprobación — el Administrador Individual la revisará y la reenviará al SuperAdmin. Una vez aprobada, podrás entrar con ese rol automáticamente.'
                        );
                    } else if (['club_admin','individual'].includes(requestedRole)) {
                        showAuthError(
                            '✅ Solicitud de "' + (rl[requestedRole] || requestedRole) +
                            '" enviada. ⏳ Pendiente de aprobación — el SuperAdmin la revisará directamente.'
                        );
                    } else {
                        showAuthError(
                            '✅ Solicitud de "' + (rl[requestedRole] || requestedRole) +
                            '" enviada. ⏳ Pendiente de confirmación — el administrador del club la revisará y la enviará al SuperAdmin.'
                        );
                    }
                } else {
                    window._addingRole = false;
                    showAuthError('✅ Registro completado. Recargando...');
                    setTimeout(() => location.reload(), 2000);
                }
                return;
            }

            const primaryData = primarySnap.data();

            // ── CHECK: If user was removed, treat as NEW registration ──
            if (primaryData.status === 'removed') {
                // ═══════════════════════════════════════════════════════════
                //  🔴🔴🔴 2026-08-23 · "MISSING OR INSUFFICIENT PERMISSIONS"
                //  AL REGISTRAR UN CLUB NUEVO CON UN CORREO QUE YA EXISTE
                //
                //  DEFECTO REPORTADO por el autor: damasorv@gmail.com, al que
                //  acababan de dar de baja de CD Día, intenta registrar
                //  "ESTRELLA CF" y la consola escupe permisos insuficientes.
                //
                //  🔑 LA CAUSA, MEDIDA CONTRA EL SERVIDOR DE REGLAS DE GOOGLE
                //  (Rules REST API, método :test — no deducida):
                //
                //   1. Aquí había un `deleteDoc(users/{uid})` para poder
                //      RECREAR el documento, porque el `allow create` sí
                //      admite role/clubId/status mientras el `allow update`
                //      los PROHÍBE (lista `hasAny`, cierre de SEC-C1).
                //   2. Pero `allow delete: if isSuperAdmin()`. **Un usuario no
                //      puede borrar su propio documento.** Y el borrado iba
                //      envuelto en `try {} catch(_) {}`: fallaba EN SILENCIO.
                //   3. Así que el `setDoc` de abajo dejaba de ser un create y
                //      pasaba a ser un UPDATE que escribía `role`, `clubId`,
                //      `clubName`, `isAuthorized` y `status` → DENEGADO.
                //
                //  El plan era correcto; lo que no existía era el permiso para
                //  ejecutarlo. Verificado con los cinco casos de la sonda: el
                //  delete DENIEGA, el update DENIEGA, el create habría pasado,
                //  y un update que sólo toca `allRoles` y campos no sensibles
                //  PASA. Por eso ahora se hace lo último y no se borra nada.
                //
                //  ⚠️ LA RAÍZ SE QUEDA COMO ESTÁ (status 'removed', el clubId
                //  antiguo) Y ES CORRECTO: esos campos son del Admin SDK desde
                //  SEC-C1. Quien los pone al día es el SuperAdmin al aprobar
                //  (`saExtApprove` en extras.js), y la solicitud le llega por
                //  `platform_requests`, que sí se puede crear — es la lista que
                //  MANDA en su panel (`saPendingItems`), no el documento de
                //  usuario. Intentar arreglar la raíz desde el cliente es
                //  exactamente la escalada de privilegios que la regla cierra.
                // ═══════════════════════════════════════════════════════════
                // Also delete any platform_requests for this user
                try {
                    const m2 = await import('https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js');
                    const prRef2 = m2.doc(fa.db, 'platform_requests', 'self_reg_' + cred.user.uid);
                    const prSnap2 = await m2.getDoc(prRef2);
                    if (prSnap2.exists()) { await m2.deleteDoc(prRef2); }
                } catch(_) {}
                window._addingRole = false;

                // ═══════════════════════════════════════════════════════════
                //  🔴🔴🔴 v551 · AQUÍ SE PERDÍAN ROLES. NO SE REEMPLAZA: SE SUMA.
                //
                //  Esta rama trata a quien tiene la RAÍZ en `status:'removed'`
                //  como un alta nueva, y montaba `freshAllRoles` con UNA SOLA
                //  entrada — la que se acaba de pedir — para escribirla con un
                //  `setDoc` SIN merge unas líneas más abajo. Resultado: **todo
                //  lo demás que tuviera en `allRoles` desaparecía**, incluidos
                //  roles VIVOS.
                //
                //  Está medido: brunoromar2012 pasó de SEIS entradas (entre
                //  ellas su Administrador Individual y dos de padre, las tres
                //  ACTIVAS) a UNA sola al volver a registrarse. La raíz decía
                //  'removed' porque le habían revocado su casilla de
                //  entrenador, pero sus otros roles seguían vivos.
                //
                //  🔑 Que la RAÍZ esté de baja no significa que la persona lo
                //  esté: desde v477 la baja marca la CASILLA, y `allRoles` es
                //  la fuente de verdad. Así que se conservan todas las entradas
                //  que no estén revocadas o rechazadas, y la nueva se AÑADE.
                // ═══════════════════════════════════════════════════════════
                const _rolesPrevios = Array.isArray(primaryData.allRoles) ? primaryData.allRoles : [];
                const _sobreviven = _rolesPrevios.filter(r =>
                    r && r.status !== 'removed' && r.status !== 'rejected');
                if (_sobreviven.length) {
                    console.warn('[v551] La raíz estaba en "removed" pero conserva ' +
                                 _sobreviven.length + ' rol(es) vivo(s): se mantienen.');
                }
                const _nuevoRol = { role: finalRole, clubId, clubName, isAuthorized: isAuthorized, firstName: firstName || null, lastName: lastName || null, displayName, playerAlias: (requestedRole === 'parent') ? (playerName || null) : null, inviteCode: (requestedRole === 'parent' && inviteCode) ? inviteCode : null, coordinatorType: _coordType || null, category: selectedCategory || null, subcategory: selectedSubcat || null };
                // ⚠️ Si esa misma plaza ya estaba viva, no se duplica.
                const _yaEsta = _sobreviven.some(r => (typeof window.cronosMismaPlaza === 'function')
                    ? window.cronosMismaPlaza(r, _nuevoRol)
                    : (r.role === finalRole && (r.clubId || null) === (clubId || null)));
                const freshAllRoles = _yaEsta ? _sobreviven.slice() : _sobreviven.concat([_nuevoRol]);
                const freshNeedsApproval = ['director', 'coordinator', 'user', 'parent', 'directivo'].includes(requestedRole);
                const freshIsUnderIndiv = !!selectedIndivId;
                const freshStatus = isAuthorized ? 'active'
                    : (freshIsUnderIndiv && freshNeedsApproval ? 'pending_individual'
                    : (freshNeedsApproval && clubId ? 'pending_club_admin'
                    : (['club_admin','individual'].includes(requestedRole) ? 'pending_sa' : 'pending')));
                const freshData = { email, isAuthorized, role: finalRole, clubId, clubName, playerAlias: (requestedRole === 'parent') ? (playerName || null) : null, inviteCode: (requestedRole === 'parent' && inviteCode) ? inviteCode : null, allRoles: freshAllRoles, status: freshStatus, requestedSlot: null, firstName: firstName || null, createdAt: fa.serverTimestamp(), lastLogin: fa.serverTimestamp(), ..._gdprConsentFields };
                if (requestedRole === 'club_admin') { freshData.requestedClubName = newClubName; freshData.requestedQuotas = { directors: reqDirectors, coordinators: reqCoordinators, coaches: reqCoaches, parents: reqParents }; }
                if (requestedRole === 'individual') { freshData.firstName = firstName; freshData.lastName = lastName; freshData.displayName = displayName; freshData.isIndividual = true; freshData.individualEntityId = selectedIndivId || null; freshData.individualOwnerId = selectedIndivId || null; freshData.individualOwnerEmail = individualOwnerEmail || null; _nuevoRol.individualEntityId = selectedIndivId || null; }
                // ⚠️ v551 · SE TOCA `_nuevoRol`, NO `freshAllRoles[0]`. Desde que
                //    los roles vivos se conservan, la posición 0 puede ser un rol
                //    ANTIGUO: escribir ahí le cambiaba la entidad y el estado a
                //    un rol que no tiene nada que ver con esta alta.
                if (freshIsUnderIndiv) { freshData.individualEntityId = selectedIndivId; freshData.individualOwnerId = selectedIndivId; freshData.individualOwnerEmail = individualOwnerEmail || null; _nuevoRol.individualEntityId = selectedIndivId; _nuevoRol.status = isAuthorized ? 'active' : 'pending_individual'; }

                // ⚠️ SE ESCRIBE SÓLO LO QUE EL DUEÑO DEL DOCUMENTO PUEDE
                //    ESCRIBIR. `role`, `clubId`, `clubName`, `isAuthorized`,
                //    `status`, `authorizedAt`, `authorizedBy` y `blockedAt`
                //    están prohibidos al cliente por la regla de users/{userId}
                //    (SEC-C1). Colarlos hacía DENEGAR LA ESCRITURA ENTERA, así
                //    que el rol nuevo tampoco se guardaba: el alta no fallaba
                //    "un poco", fallaba del todo.
                //    `createdAt` tampoco se toca: el documento ya existe y su
                //    fecha de alta no es de hoy.
                const _permitido = {
                    email,
                    allRoles:      freshAllRoles,
                    playerAlias:   freshData.playerAlias,
                    inviteCode:    freshData.inviteCode,
                    requestedSlot: null,
                    firstName:     firstName || null,
                    lastLogin:     fa.serverTimestamp(),
                    ..._gdprConsentFields,
                };
                // Datos que el SuperAdmin necesita para crear el club al aprobar.
                // NO están en la lista prohibida, así que sí se pueden escribir.
                if (freshData.requestedClubName !== undefined) _permitido.requestedClubName = freshData.requestedClubName;
                if (freshData.requestedQuotas   !== undefined) _permitido.requestedQuotas   = freshData.requestedQuotas;
                if (freshData.isIndividual      !== undefined) _permitido.isIndividual      = freshData.isIndividual;
                if (freshData.lastName          !== undefined) _permitido.lastName          = freshData.lastName;
                if (freshData.displayName       !== undefined) _permitido.displayName       = freshData.displayName;
                if (freshData.individualEntityId   !== undefined) _permitido.individualEntityId   = freshData.individualEntityId;
                if (freshData.individualOwnerId    !== undefined) _permitido.individualOwnerId    = freshData.individualOwnerId;
                if (freshData.individualOwnerEmail !== undefined) _permitido.individualOwnerEmail = freshData.individualOwnerEmail;

                await fa.setDoc(fa.doc(fa.db, 'users', cred.user.uid), _permitido, { merge: true });

                // Create platform_request according to context
                if (freshIsUnderIndiv && freshNeedsApproval) {
                    const RL_IND = { user:'Entrenador Individual', parent:'Familiar / Jugador Individual', coordinator:'Coordinador', director:'Director Deportivo', directivo:'Directivo / Empleado' };
                    await fa.setDoc(fa.doc(fa.db, 'platform_requests', 'ind_reg_' + selectedIndivId + '_' + cred.user.uid + '_' + Date.now().toString(36)), {
                        type: 'ind_sub_registration', individualOwnerId: selectedIndivId, individualOwnerEmail: individualOwnerEmail || null,
                        inviteCode: (requestedRole === 'parent' && inviteCode) ? inviteCode : null,
                        requestedEmail: email, requestedName: (firstName && lastName) ? (firstName + ' ' + lastName) : '',
                        requestedRole: finalRole, requestedRoleLabel: RL_IND[finalRole] || finalRole,
                        userUid: cred.user.uid, status: 'pending_individual', createdAt: new Date().toISOString(),
                    }).catch(function(e) { console.warn('[Chronos] Error creating platform_request:', e); });
                } else if (freshNeedsApproval && clubId) {
                    const RL2 = { user:'Entrenador', parent:'Familiar / Jugador', coordinator:'Coordinador', director:'Director Deportivo', directivo:'Directivo / Empleado' };
                    await fa.setDoc(fa.doc(fa.db, 'platform_requests', 'self_reg_' + cred.user.uid), {
                        type: 'self_registration', clubId, clubName: clubName || '', 
                        inviteCode: (requestedRole === 'parent' && inviteCode) ? inviteCode : null,
                        requestedEmail: email,
                        requestedName: (firstName && lastName) ? (firstName + ' ' + lastName) : '',
                        requestedRole: finalRole, requestedRoleLabel: RL2[finalRole] || finalRole,
                        userUid: cred.user.uid, status: 'pending_club_admin', createdAt: new Date().toISOString(),
                    }).catch(function(e) { console.warn('[Chronos] Error creating platform_request:', e); });
                } else if (['club_admin','individual'].includes(requestedRole) && !isAuthorized) {
                    // ⚠️ Mismo caso que _saReqData: sin nombre de club, aprobar
                    //    esta solicitud crearía un club llamado "Solicitud
                    //    Directa". Ésta es LA RAMA EXACTA del alta que reportó
                    //    el autor (correo existente + raíz en 'removed').
                    const _saReqData2 = {
                        type: 'self_registration', requestedEmail: email,
                        requestedName: (firstName && lastName) ? (firstName + ' ' + lastName) : '',
                        requestedRole: finalRole, requestedRoleLabel: requestedRole === 'club_admin' ? 'Administrador de Club' : 'Administrador Individual',
                        requestedClubName: (requestedRole === 'club_admin') ? (newClubName || null) : null,
                        requestedQuotas: (requestedRole === 'club_admin') ? {
                            directors: reqDirectors, coordinators: reqCoordinators,
                            coaches: reqCoaches, parents: reqParents,
                        } : null,
                        userUid: cred.user.uid, status: 'pending_sa', createdAt: new Date().toISOString(),
                    };
                    // CRITICAL: Include individualOwnerId and clubId for individual role
                    if (requestedRole === 'individual' && selectedIndivId) {
                        _saReqData2.individualOwnerId = selectedIndivId;
                        _saReqData2.clubId = selectedIndivId;
                    }
                    // 🔴 ESTE FALLO YA NO SE TRAGA. Antes iba a un console.warn
                    //    detrás de `window._CRONOS_DEBUG` —o sea, invisible— y
                    //    aun así se le decía al usuario "✅ Solicitud enviada".
                    //    Desde que la raíz NO se toca, esta solicitud es EL
                    //    ÚNICO rastro que le llega al SuperAdmin: si no se
                    //    escribe, no hay alta, y hay que decirlo.
                    try {
                        await fa.setDoc(fa.doc(fa.db, 'platform_requests', 'self_reg_' + cred.user.uid + '_' + requestedRole), _saReqData2);
                    } catch (_ePr) {
                        console.error('[Chronos] No se pudo crear la solicitud para el SuperAdmin:', _ePr);
                        try { await fa.signOut(fa.auth); } catch (_) {}
                        window._addingRole = false;
                        window._loginThisSession = false;
                        showAuthError('❌ No se ha podido registrar la solicitud: ' +
                            (_ePr && _ePr.message ? _ePr.message : _ePr) +
                            '\n\nNo se ha creado nada. Vuelve a intentarlo o avisa al administrador.');
                        return;
                    }
                }

                const rl3 = { director:'Director Deportivo', coordinator:'Coordinador', user:'Entrenador', parent:'Familiar / Jugador', directivo:'Directivo / Empleado', club_admin:'Administrador de Club', individual:'Administrador Individual' };
                if (!isAuthorized) {
                    // 🔴 v826 · la invitación, USADA antes de cerrar sesión (invite-prefill.js).
                    if (typeof window.cronosConsumirInvitacionAhora === 'function') {
                        try { await window.cronosConsumirInvitacionAhora(8000); } catch (_) {}
                    }
                    // Mantener _addingRole=true durante signOut para bloquear onAuthStateChanged
                    await fa.signOut(fa.auth);
                    window._addingRole = false;
                    window._loginThisSession = false;
                    switchTab('login');
                    if (freshIsUnderIndiv && freshNeedsApproval) {
                        showAuthError(
                            '✅ Solicitud de "' + (rl3[requestedRole] || requestedRole) + '" enviada.' +
                            ' ⏳ Pendiente de aprobación — el Administrador Individual la revisará y la reenviará al SuperAdmin.'
                        );
                    } else if (['club_admin','individual'].includes(requestedRole)) {
                        showAuthError(
                            '✅ Solicitud de "' + (rl3[requestedRole] || requestedRole) + '" enviada.' +
                            ' ⏳ Pendiente de aprobación — el SuperAdmin la revisará directamente.'
                        );
                    } else {
                        showAuthError(
                            '✅ Solicitud de "' + (rl3[requestedRole] || requestedRole) + '" enviada.' +
                            ' ⏳ Pendiente de aprobación del administrador del club.'
                        );
                    }
                } else {
                    window._addingRole = false;
                    showAuthError('✅ Registro completado. Recargando...');
                    setTimeout(function() { location.reload(); }, 2000);
                }
                return;
            }

            // 2. Verificar duplicado en allRoles (only if NOT removed)
            const currentRoles = primaryData.allRoles || [{
                role:        primaryData.role,
                clubId:      primaryData.clubId      || null,
                clubName:    primaryData.clubName    || null,
                isAuthorized: primaryData.isAuthorized || false,
            }];

            // ═══════════════════════════════════════════════════════════════
            //  v540 · EL DUPLICADO ES POR PLAZA, Y LO REVOCADO NO CUENTA
            //
            //  🔑🔑🔑 Antes se comparaba sólo rol + club, así que a un
            //  entrenador que ya llevaba un F7 y pedía un F11 —combinación
            //  LEGAL desde v537— se le respondía "Ya tienes el rol de
            //  entrenador en este club". La regla de los dos equipos ya se ha
            //  comprobado más arriba: si hemos llegado hasta aquí, la
            //  combinación es legal y lo único que queda por mirar es si esa
            //  plaza CONCRETA ya la tiene.
            //
            //  🔑🔑 Y el estado importa. El comentario de arriba decía
            //  "(only if NOT removed)" pero el código no lo hacía: medido por
            //  REST, brunoromar2012 tiene sus TRES entradas de entrenador en
            //  `removed` y aun así el formulario le cerraba la puerta con un
            //  "ya tienes una solicitud registrada". Una plaza revocada o
            //  rechazada está libre y se puede volver a pedir.
            //
            //  ⚠️ UNA SOLICITUD PENDIENTE SÍ SIGUE CONTANDO: si no, cada
            //  intento crearía otra y el administrador vería la lista llena de
            //  la misma persona.
            // ═══════════════════════════════════════════════════════════════
            const _plazaPedida = {
                role:        requestedRole,
                clubId:      clubId || null,
                category:    selectedCategory || null,
                subcategory: selectedSubcat   || null,
            };
            const _plazaLibre = (r) => !r || r.status === 'removed' || r.status === 'rejected';
            let duplicate = currentRoles.find(r =>
                !_plazaLibre(r) && (
                    typeof window.cronosMismaPlaza === 'function'
                        ? window.cronosMismaPlaza(r, _plazaPedida)
                        : (r.role === requestedRole && (r.clubId || null) === (clubId || null))
                )
            );

            // 🔑 v540 · LA PLAZA, TAMBIÉN EN EL IDENTIFICADOR DEL DOCUMENTO.
            // `self_reg_<uid>_<rol>_<club>` y `users/<uid>_<rol>_<club>` son el
            // MISMO id para los dos equipos de un entrenador: pedir el segundo
            // sobrescribía en silencio la solicitud y el documento del primero.
            // Sólo se añade para el rol de entrenador y sólo si hay categoría,
            // para no mover de sitio los identificadores ya escritos.
            const _sufijoPlaza = (requestedRole === 'user' && selectedCategory)
                ? '_' + (typeof window.cronosTeamSlug === 'function'
                    ? window.cronosTeamSlug(String(selectedCategory) + '-' + (selectedSubcat || ''))
                    : String(selectedCategory).toLowerCase().replace(/[^a-z0-9]+/g, '-'))
                : '';

            // Si el club del duplicate ya no existe, ignorarlo y limpiar el rol
            //
            // 🔴 v560 · DOS AGUJEROS AQUÍ, y los dos borraban datos buenos:
            //
            //  1. El filtro era `r.role === requestedRole && r.clubId === …`,
            //     SIN CATEGORÍA: se llevaba por delante TODAS las plazas de ese
            //     rol en el club, no sólo la del duplicado. A un entrenador con
            //     Alevín C y Regional A le borraba las dos.
            //  2. `getDoc` sin comprobar el origen: sin cobertura se resuelve
            //     contra la CACHÉ y `exists()` sale false para un club que sí
            //     existe → se borraban los roles de un club perfectamente vivo,
            //     y el `setDoc` lo subía al recuperar la red. Es la misma
            //     lección que ya está escrita en la limpieza de roles huérfanos
            //     del arranque de sesión.
            if (duplicate && duplicate.clubId) {
                try {
                    // 🔒 SEC-L05 (Fase 1b) · aquí sólo se pregunta si la entidad
                    //    EXISTE (para no borrar roles de un club vivo). El espejo
                    //    responde a eso igual de bien, y sin abrir `clubs`.
                    const dupClubSnap = await fa.getDoc(fa.doc(fa.db, 'clubs_public', duplicate.clubId));
                    const _desdeCache = !!(dupClubSnap.metadata && dupClubSnap.metadata.fromCache);
                    if (!dupClubSnap.exists() && !_desdeCache) {
                        const cleanedRoles = currentRoles.filter(r =>
                            !(typeof window.cronosMismaPlaza === 'function'
                                ? window.cronosMismaPlaza(r, duplicate)
                                : (r.role === requestedRole && r.clubId === duplicate.clubId))
                        );
                        await fa.setDoc(fa.doc(fa.db, 'users', cred.user.uid),
                            { allRoles: cleanedRoles }, { merge: true });
                        duplicate = null;
                    }
                } catch(_) {}
            }

            if (duplicate) {
                // NO limpiar _addingRole aquí — hacerlo después del signOut
                const ROLE_LABELS = {
                    user: 'entrenador', parent: 'familiar / jugador',
                    coordinator: 'coordinador', director: 'director deportivo',
                    club_admin: 'administrador de club', individual: 'administrador individual',
                };
                const roleLabel = ROLE_LABELS[requestedRole] || requestedRole;
                const clubInfo = clubId ? ' en este club' : '';

                // Determinar mensaje según si está activo o pendiente
                let duplicateMsg = '';
                if (duplicate.isAuthorized) {
                    duplicateMsg = '✅ Ya tienes el rol de "' + roleLabel + '"' + clubInfo +
                        ' y está activado. Inicia sesión y selecciónalo.';
                } else {
                    // Consultar estado de la platform_request
                    let prStatus = null;
                    try {
                        const m = await import('https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js');
                        // Probar los dos formatos de ID posibles
                        // El formato CON plaza va primero (v540): es el que
                        // escriben las solicitudes nuevas de entrenador. Los
                        // otros tres se conservan para las ya escritas.
                        const prIds = [
                            'self_reg_' + cred.user.uid + '_' + requestedRole + '_' + (clubId || '') + _sufijoPlaza,
                            'self_reg_' + cred.user.uid + '_' + requestedRole + '_' + (clubId || ''),
                            'self_reg_' + cred.user.uid + '_' + requestedRole,
                            'self_reg_' + cred.user.uid,
                        ];
                        for (const prId of prIds) {
                            const prSnap = await m.getDoc(m.doc(fa.db, 'platform_requests', prId));
                            if (prSnap.exists()) {
                                const prData = prSnap.data();
                                // Verificar que corresponde al rol que se está solicitando
                                if (!prData.requestedRole || prData.requestedRole === requestedRole) {
                                    prStatus = prData.status;
                                    break;
                                }
                            }
                        }
                    } catch (_) {}

                    let statusMsg = ' ⏳ Pendiente de aprobación. Inicia sesión para comprobar el estado.';
                    // Prioridad: 1. Estado en allRoles (más actualizado), 2. Estado en platform_request
                    const finalStatus = (duplicate && duplicate.status) || prStatus;
                    const isDupUnderIndiv = !!(duplicate.individualEntityId || duplicate.individualOwnerId || selectedIndivId);

                    if (finalStatus === 'pending_individual') {
                        statusMsg = ' ⏳ Pendiente de que el Administrador Individual la revise y la reenvíe al SuperAdmin.';
                    } else if (finalStatus === 'pending_club_admin') {
                        if (isDupUnderIndiv) {
                            statusMsg = ' ⏳ Pendiente de que el Administrador Individual la reenvíe al SuperAdmin.';
                        } else {
                            statusMsg = ' ⏳ Pendiente de que el administrador del club la reenvíe al SuperAdmin.';
                        }
                    } else if (finalStatus === 'pending_sa' || finalStatus === 'pending') {
                        statusMsg = ' ⏳ Reenviada al SuperAdmin. Espera la confirmación final.';
                    } else if (finalStatus === 'sa_approved' || (duplicate && duplicate.isAuthorized)) {
                        statusMsg = ' ✅ Aprobada. Inicia sesión para activarla.';
                    } else if (finalStatus === 'rejected') {
                        if (isDupUnderIndiv) {
                            statusMsg = ' ❌ Rechazada. Contacta con tu Administrador Individual.';
                        } else {
                            statusMsg = ' ❌ Rechazada. Contacta con tu administrador de club.';
                        }
                    }

                    duplicateMsg = 'Ya tienes una solicitud de "' + roleLabel + '"' + clubInfo + ' registrada.' + statusMsg;
                }

                // Sign out y mostrar mensaje
                await fa.signOut(fa.auth).catch(() => {});
                window._addingRole = false;
                window._loginThisSession = false;
                switchTab('login');
                showAuthError(duplicateMsg);
                return;
            }

            // 3. Añadir nuevo rol al array allRoles
            const needsApprovalFlag = ['director', 'coordinator', 'user', 'parent', 'directivo'].includes(requestedRole);
            const isAddingUnderIndiv = !!selectedIndivId && needsApprovalFlag;
            const newRoleEntry = {
                role:        finalRole,
                clubId:      clubId,
                clubName:    clubName,
                isAuthorized: isAuthorized,
                status:      isAuthorized ? 'active' : (isAddingUnderIndiv ? 'pending_individual' : (needsApprovalFlag && clubId ? 'pending_club_admin' : 'pending')),
                firstName:   firstName || null,
                lastName:    lastName || null,
                displayName: displayName,
                playerAlias: (requestedRole === 'parent') ? (playerName || null) : null,
                coordinatorType: _coordType || null,
                category:    selectedCategory || null,
                subcategory: selectedSubcat   || null,
            };
            if (selectedIndivId) {
                newRoleEntry.individualEntityId = selectedIndivId;
            }

            currentRoles.push(newRoleEntry);

            // 4. Actualizar documento principal (always works — user writes own doc)
            const updateData = { allRoles: currentRoles };
            if (requestedRole === 'parent' && playerName) {
                updateData.playerAlias = playerName;
            }
            if (selectedIndivId) {
                updateData.individualEntityId = selectedIndivId;
                updateData.individualOwnerId = selectedIndivId;
                updateData.individualOwnerEmail = individualOwnerEmail || null;
            }
            await fa.setDoc(
                fa.doc(fa.db, 'users', cred.user.uid),
                updateData,
                { merge: true }
            );

            // 5. Crear documento secundario (para queries del club admin)
            // This may fail due to Firestore rules (doc ID != uid), so wrap in try-catch
            const needsApprovalSecondary = ['director', 'coordinator', 'user', 'parent', 'directivo'].includes(requestedRole);
            const secondaryStatus = isAuthorized ? 'active' : (isAddingUnderIndiv ? 'pending_individual' : (needsApprovalSecondary && clubId ? 'pending_club_admin' : 'pending'));
            try {
                const secondaryId = cred.user.uid + '_' + requestedRole + '_' + (clubId || selectedIndivId || 'global') + _sufijoPlaza;
                const secondaryData = {
                    email,
                    uid:       cred.user.uid,
                    isAuthorized,
                    role:      finalRole,
                    clubId,
                    clubName,
                    status:    secondaryStatus,
                    createdAt: fa.serverTimestamp(),
                    lastLogin: fa.serverTimestamp(),
                };
                if (requestedRole === 'club_admin') {
                    secondaryData.requestedClubName = newClubName;
                    secondaryData.requestedQuotas   = {
                        directors:    reqDirectors,
                        coordinators: reqCoordinators,
                        coaches:      reqCoaches,
                        parents:      reqParents,
                    };
                }
                if (requestedRole === 'individual') {
                    secondaryData.firstName    = firstName;
                    secondaryData.lastName     = lastName;
                    secondaryData.displayName  = displayName;
                    secondaryData.isIndividual = true;
                }
                if (selectedIndivId) {
                    secondaryData.individualEntityId = selectedIndivId;
                    secondaryData.individualOwnerId = selectedIndivId;
                }
                await fa.setDoc(fa.doc(fa.db, 'users', secondaryId), secondaryData);
            } catch (secErr) {
                console.warn('[Chronos] Secondary doc creation failed (permissions). Non-critical — allRoles is the source of truth.', secErr.message);
            }

            // 6. Crear platform_request según el rol
            const needsApproval = ['director', 'coordinator', 'user', 'parent', 'directivo'].includes(requestedRole);
            const needsSAApprovalDirect = ['club_admin', 'individual'].includes(requestedRole);

            if (isAddingUnderIndiv) {
                // Sub-usuario bajo entidad individual → Administrador Individual primero
                try {
                    const ROLE_LABELS = { user:'Entrenador Individual', parent:'Familiar / Jugador Individual', coordinator:'Coordinador', director:'Director Deportivo', directivo:'Directivo / Empleado' };
                    const reqId = 'ind_reg_' + selectedIndivId + '_' + cred.user.uid + '_' + Date.now().toString(36);
                    await fa.setDoc(fa.doc(fa.db, 'platform_requests', reqId), {
                        type: 'ind_sub_registration',
                        individualOwnerId: selectedIndivId,
                        individualOwnerEmail: individualOwnerEmail || null,
                        requestedEmail: email,
                        requestedName: (firstName && lastName) ? (firstName + ' ' + lastName) : '',
                        requestedRole: finalRole,
                        requestedRoleLabel: ROLE_LABELS[finalRole] || finalRole,
                        requestedCategory: selectedCategory || null,
                        requestedSubcategory:   selectedSubcat   || null,
                        userUid: cred.user.uid,
                        status: 'pending_individual',
                        createdAt: new Date().toISOString(),
                    });
                } catch (prErr) {
                    console.warn('[Chronos] Error creando platform_request individual:', prErr.message);
                }

            } else if (needsSAApprovalDirect) {
                // club_admin e individual: platform_request directamente al SA
                // Necesario porque el doc principal tiene status:'active' (ya tiene otros roles)
                // y el SA no lo vería sin este platform_request
                try {
                    const saReqId = 'self_reg_' + cred.user.uid + '_' + requestedRole;
                    const _saReqData3 = {
                        type:              'self_registration',
                        requestedEmail:    email,
                        requestedName:     (firstName && lastName) ? (firstName + ' ' + lastName) : '',
                        requestedRole:     finalRole,
                        requestedRoleLabel: requestedRole === 'club_admin' ? 'Administrador de Club' : 'Administrador Individual',
                        requestedClubName: newClubName || null,
                        requestedQuotas:   requestedRole === 'club_admin' ? {
                            directors: reqDirectors, coordinators: reqCoordinators,
                            coaches: reqCoaches, parents: reqParents,
                        } : null,
                        userUid:    cred.user.uid,
                        status:     'pending_sa',
                        createdAt:  new Date().toISOString(),
                    };
                    // CRITICAL: Include individualOwnerId and clubId for individual role
                    if (requestedRole === 'individual' && selectedIndivId) {
                        _saReqData3.individualOwnerId = selectedIndivId;
                        _saReqData3.clubId = selectedIndivId;
                    }
                    await fa.setDoc(fa.doc(fa.db, 'platform_requests', saReqId), _saReqData3);
                } catch (prErr) {
                    console.warn('[Chronos] Error creando platform_request SA:', prErr.message);
                }

            } else if (needsApproval && clubId) {
                // Entrenador, coordinador, director, padre: al Admin del Club primero
                try {
                    const ROLE_LABELS = { user:'Entrenador', parent:'Familiar / Jugador', coordinator:'Coordinador', director:'Director Deportivo', directivo:'Directivo / Empleado' };
                    const reqId = 'self_reg_' + cred.user.uid + '_' + requestedRole + '_' + (clubId || '') + _sufijoPlaza;
                    await fa.setDoc(fa.doc(fa.db, 'platform_requests', reqId), {
                        type: 'self_registration',
                        clubId: clubId,
                        clubName: clubName || '',
                        requestedEmail: email,
                        requestedName: (firstName && lastName) ? (firstName + ' ' + lastName) : '',
                        requestedRole: finalRole,
                        requestedRoleLabel: ROLE_LABELS[finalRole] || finalRole,
                        requestedCategory: selectedCategory || null,
                        requestedSubcategory:   selectedSubcat   || null,
                        requestedCoordinatorType: _coordType || null,
                        requestedSlot:     requestedSlot    || null,
                        userUid: cred.user.uid,
                        status: 'pending_club_admin',
                        createdAt: new Date().toISOString(),
                    });
                } catch (prErr) {
                    console.warn('[Chronos] platform_request creation failed:', prErr.message);
                }
            }

            // Mostrar resultado — IMPORTANTE: no limpiar _addingRole antes del signOut
            // para evitar que onAuthStateChanged muestre el selector de roles
            const roleLabel = {
                club_admin: 'Administrador de Club',
                director: 'Director Deportivo',
                coordinator: 'Coordinador',
                user: 'Entrenador',
                parent: 'Familiar / Jugador',
                directivo: 'Directivo / Empleado',
                individual: 'Administrador Individual',
            };

            if (isAuthorized) {
                // Rol directo (superadmin o invitación) — entrar sin esperar
                window._addingRole = false;
                showAuthError(
                    '✅ Rol "' + (roleLabel[requestedRole] || requestedRole) +
                    '" registrado correctamente. Recargando...'
                );
                setTimeout(() => location.reload(), 2000);

            } else if (isAddingUnderIndiv) {
                // Sub-usuario bajo entidad individual → mensaje para Administrador Individual
                await fa.signOut(fa.auth);
                window._addingRole = false;
                window._loginThisSession = false;
                const rl = roleLabel[requestedRole] || requestedRole;
                switchTab('login');
                showAuthError(
                    '✅ Solicitud de "' + rl + '" enviada. ' +
                    '⏳ Pendiente de aprobación — el Administrador Individual la revisará y la reenviará al SuperAdmin. ' +
                    'Una vez aprobada, podrás entrar con ese rol automáticamente.'
                );

            } else if (needsApproval) {
                // ROL PENDIENTE (club): mantener _addingRole=true durante signOut
                // para que onAuthStateChanged no abra el selector de roles
                await fa.signOut(fa.auth);
                window._addingRole = false;
                window._loginThisSession = false;

                // Mostrar mensaje claro de pendiente
                const rl = roleLabel[requestedRole] || requestedRole;
                switchTab('login');
                showAuthError(
                    '✅ Solicitud de "' + rl + '" enviada. ' +
                    '⏳ Pendiente de aprobación — el administrador del club la enviará al SuperAdmin. ' +
                    'Una vez aprobada, podrás entrar con ese rol automáticamente.'
                );

            } else {
                window._addingRole = false;
                showAuthError('✅ Rol solicitado. Pendiente de aprobación. Recargando...');
                setTimeout(() => location.reload(), 2000);
            }

        } else {
            // ═══════════════════════════════════════════════════
            // NUEVO USUARIO (primer registro)
            // ═══════════════════════════════════════════════════

            const allRoles = [{
                role:        finalRole,
                clubId:      clubId,
                clubName:    clubName,
                isAuthorized: isAuthorized,
                firstName:   firstName || null,
                lastName:    lastName || null,
                displayName: displayName,
                category:    selectedCategory || null,
                subcategory: selectedSubcat   || null,
                coordinatorType: _coordType || null,
            }];

            // Determine status: pending_club_admin for roles needing club+SA approval
            const needsClubApproval = ['director', 'coordinator', 'user', 'parent', 'directivo'].includes(requestedRole);
            const _isNewUnderIndiv = !!selectedIndivId && needsClubApproval;
            // ═══ INDIVIDUAL: el administrador individual SIEMPRE necesita aprobación del SA ═══
            // El flujo correcto es: Registro → SA aprueba → Activo
            // NUNCA se auto-autoriza, ni siquiera el primer admin
            let _isIndividualAdmin = false;
            if ((finalRole === 'individual' || finalRole === 'admin_individual') && selectedIndivId) {
                _isIndividualAdmin = true;
            }
            const needsSAApproval   = ['club_admin'].includes(requestedRole) || _isIndividualAdmin;
            // El administrador individual NUNCA se auto-autoriza — siempre necesita SA
            const userStatus = isAuthorized
                ? 'active'
                : _isNewUnderIndiv ? 'pending_individual'
                : needsClubApproval ? 'pending_club_admin'
                : needsSAApproval   ? 'pending_sa'
                : 'pending';

            const userData = {
                email,
                isAuthorized,
                role:          finalRole,
                clubId,
                clubName,
                allRoles,
                status:        userStatus,
                requestedSlot: null,
                createdAt:     fa.serverTimestamp(),
                lastLogin:     fa.serverTimestamp(),
                ..._gdprConsentFields,
            };

            let _isFirstIndividualAdmin = false;
            if (requestedRole === 'club_admin' || (finalRole === 'individual' && !_isFirstIndividualAdmin)) {
                userData.requestedClubName = newClubName || clubName || '';
                userData.requestedQuotas   = {
                    directors:    reqDirectors,
                    coordinators: reqCoordinators,
                    coaches:      reqCoaches,
                    parents:      reqParents,
                };
            }

            if (finalRole === 'individual' || finalRole === 'admin_individual') {
                userData.role = 'individual'; // Normalizar a 'individual' para evitar estados divididos
                userData.firstName    = firstName;
                userData.lastName     = lastName;
                userData.displayName  = displayName;
                userData.isIndividual = true;
                userData.individualEntityId = selectedIndivId || null;
                userData.individualOwnerId  = selectedIndivId || null;
                userData.individualOwnerEmail = individualOwnerEmail || null;
                // CRITICAL: also set individualEntityId in allRoles so saIndividuals() can map
                allRoles[0].role = 'individual';
                allRoles[0].individualEntityId = selectedIndivId || null;
                // El admin individual SIEMPRE empieza como pending_sa — el SA debe aprobar
                allRoles[0].isAuthorized = false;
                allRoles[0].status = 'pending_sa';
                userData.isAuthorized = false;
                userData.status = 'pending_sa';
            }

            // Sub-usuario bajo entidad individual: añadir campos individuales y actualizar allRoles
            if (_isNewUnderIndiv) {
                userData.individualEntityId   = selectedIndivId;
                userData.individualOwnerId    = selectedIndivId;
                userData.individualOwnerEmail = individualOwnerEmail || null;
                allRoles[0].individualEntityId = selectedIndivId;
                allRoles[0].status = 'pending_individual';
            }

            await fa.setDoc(fa.doc(fa.db, 'users', cred.user.uid), userData);

            // --- VINCULACIÓN INMEDIATA (PADRES - AÑADIR ROL) ---
            const targetEntityId = clubId || selectedIndivId;
            if (requestedRole === 'parent' && inviteCode && targetEntityId) {
                try {
                    const { collection, getDocs, query, where, updateDoc, doc } = await import(
                        'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js');
                    const linkSnap = await getDocs(query(
                        collection(fa.db, 'cronos_player_links'),
                        where('inviteCode', '==', inviteCode),
                        where('clubId', '==', targetEntityId)
                    ));
                    linkSnap.forEach(async d => {
                        // 🔒 v813 · sólo un vínculo SIN dueño: antes se le ponía este
                        // parentUid a TODOS los «J10» del club, de cualquier equipo.
                        if (d.data().parentUid) return;
                        await updateDoc(doc(fa.db, 'cronos_player_links', d.id), {
                            parentUid:   cred.user.uid,
                            parentEmail: email,
                            parentName:  (firstName + ' ' + lastName).trim() || email
                        });
                    });
                } catch(e) { console.warn('[Auth] Auto-vinculación inmediata (add role) fallida:', e.message); }
            }

            // Si es admin individual, crear platform_request para que el SA apruebe
            // y para que checkAuthorization() pueda auto-activar al usuario
            // NUNCA se actualiza hasAdmin hasta que el SA apruebe
            // NOTA: Esta platform_request NO aparecerá duplicada en saRequests()
            // porque filtramos self_registration+club_admin/individual de la sección de reenviados
            if (_isIndividualAdmin && selectedIndivId) {
                try {
                    const _m4 = await import('https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js');
                    const _prId = 'ind_admin_' + selectedIndivId + '_' + cred.user.uid + '_' + Date.now().toString(36);
                    await _m4.setDoc(_m4.doc(fa.db, 'platform_requests', _prId), {
                        type: 'ind_admin_registration',
                        status: 'pending_sa',
                        individualOwnerId: selectedIndivId,
                        individualOwnerEmail: individualOwnerEmail || null,
                        requestedEmail: email,
                        requestedName: (firstName && lastName) ? (firstName + ' ' + lastName) : (firstName || email),
                        requestedRole: 'individual',
                        requestedRoleLabel: 'Administrador Individual',
                        userUid: cred.user.uid,
                        createdAt: new Date().toISOString(),
                    });
                } catch(_e) { console.warn('[Chronos] Error creando platform_request para admin individual:', _e.message); }
            }

            // Crear platform_request según el rol
            // club_admin e individual: el user doc ya tiene status:'pending_sa'
            // El SA los verá directamente en la lista de "Registros pendientes"
            // No hace falta platform_request para evitar duplicados en el panel SA
            const _newUserUnderIndiv = _isNewUnderIndiv;
            if (_newUserUnderIndiv) {
                // Sub-usuario bajo entidad individual → Administrador Individual primero
                const reqId = 'ind_reg_' + selectedIndivId + '_' + cred.user.uid + '_' + Date.now().toString(36);
                const RLABELS_IND = { user:'Entrenador Individual', parent:'Familiar / Jugador Individual', coordinator:'Coordinador', director:'Director Deportivo', directivo:'Directivo / Empleado' };
                await fa.setDoc(fa.doc(fa.db, 'platform_requests', reqId), {
                    type:              'ind_sub_registration',
                    individualOwnerId: selectedIndivId,
                    individualOwnerEmail: individualOwnerEmail || null,
                    requestedEmail:    email,
                    requestedName:     (firstName && lastName) ? (firstName + ' ' + lastName) : '',
                    requestedRole:     finalRole,
                    requestedRoleLabel: RLABELS_IND[finalRole] || finalRole,
                    requestedCategory: selectedCategory || null,
                    requestedSubcategory:   selectedSubcat   || null,
                    userUid:           cred.user.uid,
                    status:            'pending_individual',
                    createdAt:         new Date().toISOString(),
                });
            } else if (needsClubApproval && clubId) {
                // Entrenador, coordinador, director, padre → Admin Club primero
                const reqId = 'self_reg_' + cred.user.uid;
                const RLABELS = { user:'Entrenador', parent:'Familiar / Jugador', coordinator:'Coordinador', director:'Director Deportivo', directivo:'Directivo / Empleado' };
                await fa.setDoc(fa.doc(fa.db, 'platform_requests', reqId), {
                    type:              'self_registration',
                    clubId:            clubId,
                    clubName:          clubName || '',
                    requestedEmail:    email,
                    requestedName:     (firstName && lastName) ? (firstName + ' ' + lastName) : '',
                    requestedRole:     finalRole,
                    requestedRoleLabel: RLABELS[finalRole] || finalRole,
                    requestedCategory: selectedCategory || null,
                    requestedSubcategory:   selectedSubcat   || null,
                    requestedSlot:     requestedSlot    || null,
                    userUid:           cred.user.uid,
                    status:            'pending_club_admin',
                    createdAt:         new Date().toISOString(),
                });
            }

            // Post-registro
            if (!isAuthorized) {
                // _addingRole sigue true → bloquea el observer durante signOut
                await fa.signOut(fa.auth);
                window._addingRole = false;
                window._loginThisSession = false;

                const msgByRole = {
                    club_admin: '✅ Solicitud de club enviada al SuperAdmin. Recibirás confirmación por correo.',
                    individual: '✅ Solicitud enviada al SuperAdmin. Pendiente de aprobación.',
                };
                const rl = { director:'Director Deportivo', coordinator:'Coordinador',
                              user:'Entrenador', parent:'Familiar / Jugador', directivo:'Directivo / Empleado' };
                switchTab('login');
                if (_newUserUnderIndiv) {
                    showAuthError(
                        '✅ Solicitud de "' + (rl[requestedRole] || rl[finalRole] || requestedRole) + '" enviada correctamente. ' +
                        '⏳ Pendiente de aprobación — el Administrador Individual la revisará y la reenviará al SuperAdmin. ' +
                        'Cuando sea aprobada podrás entrar con ese rol automáticamente.'
                    );
                } else {
                    showAuthError(
                        msgByRole[requestedRole] || msgByRole[finalRole] ||
                        '✅ Solicitud de "' + (rl[requestedRole] || rl[finalRole] || requestedRole) + '" enviada correctamente. ' +
                        '⏳ Pendiente de confirmación — el administrador del club la revisará y la enviará al SuperAdmin. ' +
                        'Cuando sea aprobada podrás entrar con ese rol automáticamente.'
                    );
                }
            } else {
                window._addingRole = false;
                if (_isIndividualAdmin) {
                    // Admin individual siempre necesita aprobación del SA
                    await fa.signOut(fa.auth);
                    window._addingRole = false;
                    window._loginThisSession = false;
                    switchTab('login');
                    showAuthError('✅ Solicitud de Administrador Individual enviada. ⏳ Pendiente de aprobación por el SuperAdmin. Una vez aprobada, podrás entrar con ese rol automáticamente.');
                } else {
                    showAuthError('✅ Registro completado. Entrando…');
                }
            }
        }

    } catch(e) {
        window._addingRole = false;
        const msgs = {
            'auth/invalid-email':        'Email no válido.',
            'auth/user-not-found':        'Usuario no encontrado.',
            'auth/wrong-password':        'Contraseña incorrecta.',
            'auth/invalid-credential':    'Email o contraseña incorrectos.',
            'auth/weak-password':         'Contraseña demasiado corta (mínimo 6 caracteres).',
            // 🔐 v862 · segundo factor (TOTP)
            'cronos/mfa-cancelado':       'Acceso cancelado: hace falta el código de 6 dígitos de tu app de autenticación.',
            'auth/invalid-verification-code': 'Código de verificación incorrecto. Vuelve a intentarlo.',
            // 📶 v868 · sin red, entrar con contraseña es imposible: decirlo claro
            // (2ª prueba de campo, 27-11: se veía el error crudo de Firebase).
            'auth/network-request-failed': 'Sin conexión: para entrar con contraseña hace falta red. Si ya habías entrado en la app instalada, ciérrala y ábrela desde su icono.',
        };
        showAuthError(msgs[e.code] || ('Error: ' + e.message));
        window._loginThisSession = false;
    }
}

// ── Entrar en la app ──────────────────────────────────────────
// ════════════════════════════════════════════════════════════════════
//  SELECCIÓN DE ROL Y ARRANQUE DE LA APLICACIÓN
//  (enterApp / showRoleSelection / selectOption / _saPickTestClub /
//   _launchWithRole / _renderCoordinatorTypePill)
//  Extraídas a js/services/auth/role-launch.js (auditoría 2026-07-22,
//  monolito #4, paso 1). Se importan arriba, en la cabecera del módulo:
//  este archivo sigue llamando a enterApp() y publicando los tres alias
//  window.enterApp / showRoleSelector / selectOption.
// ════════════════════════════════════════════════════════════════════

// ── Logout ─────────────────────────────────────────────────
window.logoutUser = async () => {
    if (!confirm('¿Seguro que deseas salir y volver al inicio?')) return;
    // 🔐 v720 · EL UID SE CAPTURA AQUÍ, ANTES DE TOCAR NADA. La purga de
    // logout ahora se limita a las claves de quien sale (ver
    // js/services/firestore-storage.js): sin este dato barrería el almacén
    // entero y se llevaría el partido en curso de la otra cuenta abierta en
    // otra pestaña.
    const _uidSaliente = (window._cronosCurrentUser && window._cronosCurrentUser.uid) ||
                         (window._cronos_auth && window._cronos_auth.auth &&
                          window._cronos_auth.auth.currentUser &&
                          window._cronos_auth.auth.currentUser.uid) || '';
    // 🔒 v772 · SOLTAR LA PLAZA ANTES DE NADA. Este «Cerrar Sesión» (el del
    // selector de roles, entre otros) NO la soltaba —sólo lo hacía el
    // `cerrarSesion` de security-and-state.js— y además vacía
    // `sessionStorage`, que es donde vive la identidad de la pestaña: la marca
    // se quedaba en la base de datos a nombre de este aparato hasta caducar.
    // Tiene que ir ANTES del `signOut` (después ya no hay permiso para tocarla).
    try {
        if (typeof window.cronosSesionLibera === 'function') await window.cronosSesionLibera();
    } catch (e) { /* caducará sola */ }
    sessionStorage.clear();
    // [Cronos-Privacy] Logout: purga de la PII del usuario que sale.
    if (typeof window._cronosPurgeAllLocalPII === 'function') window._cronosPurgeAllLocalPII(_uidSaliente);

    // [Cronos-Privacy] La caché EN DISCO de Firestore no la cubre la purga de
    // localStorage, y sus lecturas no pasan por las reglas: hay que borrarla
    // también antes de dejar el dispositivo al siguiente usuario. Se hace
    // DESPUÉS del signOut y ANTES de recargar; nunca lanza.
    const _limpiarCache = async () => {
        if (typeof window._cronosClearFirestoreCache === 'function') {
            await window._cronosClearFirestoreCache();
        }
    };

    if (window._cronos_auth?.auth) {
        try {
            const { signOut } = await import('https://www.gstatic.com/firebasejs/10.12.2/firebase-auth.js');
            await signOut(window._cronos_auth.auth).catch(() => {});
        } catch (_) { /* seguir: la salida no puede quedar bloqueada */ }
    }
    await _limpiarCache();
    location.reload();
};

// ── Exportación Global ───────────────────────────────────────
// ⚠️ ESTAS ASIGNACIONES SON LA ÚLTIMA LÍNEA QUE EJECUTA EL MÓDULO.
//    Todo lo que este fichero publica en `window` depende de que la
//    evaluación llegue hasta aquí. Cualquier cosa que la interrumpa antes
//    —el import estático de ./auth/role-launch.js que no resuelva, una
//    respuesta que no sea JS válido al pedir el fichero, un throw previo—
//    deja el formulario de acceso cableado a un global que no existe, y el
//    síntoma es un escueto "doAuth is not defined" al pulsar Enviar, sin
//    pista de la causa real. Por eso el enganche del formulario ya no
//    descansa solo en esto (ver el listener de más abajo).
window.switchTab            = switchTab;
window.handleRoleChange     = handleRoleChange;
window.handleEntityChange   = handleEntityChange;
window.doAuth               = doAuth;
window.selectOption         = selectOption;
window._checkAuthorization  = checkAuthorization;
window.enterApp             = enterApp;
window.showRoleSelector     = showRoleSelection;
window.showAuthError        = showAuthError;

// ── Enganche del formulario de acceso / registro ─────────────────────
//
// El formulario llevaba el envío cableado en el HTML como
//     onsubmit="event.preventDefault(); doAuth();"
// es decir, resolviendo un GLOBAL en el momento del click. Eso convierte
// cualquier fallo de carga de este módulo en un "doAuth is not defined" al
// pulsar el botón: el formulario queda muerto y el mensaje no dice nada de
// la causa. Aquí se engancha la referencia DIRECTA a la función, sin pasar
// por `window`: si este código corre, el formulario funciona; y si no corre,
// el respaldo del HTML avisa de que la app aún está cargando.
//
// Se marca el formulario para no enganchar dos veces (este fichero puede
// re-evaluarse si alguna vista lo reinyecta) y para que el respaldo del HTML
// no dispare un segundo envío.
function _cronosEnlazaFormularioAuth() {
    const form = document.getElementById('auth-form');
    if (!form || form.dataset.cronosAuthEnlazado === '1') return;
    form.dataset.cronosAuthEnlazado = '1';
    form.addEventListener('submit', (ev) => {
        ev.preventDefault();
        doAuth();
    });
    // Ya hay listener: el onsubmit en línea sobra y sólo puede estorbar.
    form.removeAttribute('onsubmit');

    // ⚠️ RED DE SEGURIDAD: el botón no puede quedarse `disabled` por nada.
    const authBtn = document.getElementById('auth-btn');
    if (authBtn) authBtn.disabled = false;

    // Y la casilla de consentimiento se cablea aquí también, no solo en
    // switchTab, para que la pista visual siga al estado real del check.
    const gdprChk = document.getElementById('gdpr-consent');
    if (gdprChk && !gdprChk._gdprWired) {
        gdprChk.addEventListener('change', syncAuthBtnConsent);
        gdprChk._gdprWired = true;
    }
}

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', _cronosEnlazaFormularioAuth);
} else {
    _cronosEnlazaFormularioAuth();
}