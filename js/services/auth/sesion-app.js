// ══════════════════════════════════════════════════════════════════════════
//  📶 v867 · LA SESIÓN DE LA APP INSTALADA (Fase 2b de la pérdida de red)
//
//  Prueba de campo del 26-11 (VALIDACION §4): cerrada la app sin red, no
//  dejaba entrar. Desde v638 la sesión vive en sessionStorage y muere al
//  cerrar la app; volver a entrar exige contraseña, y eso exige red.
//
//  DECISIÓN DEL TITULAR (27-11):
//   · SÓLO en la app instalada (abierta desde el icono: display-mode
//     standalone, o navigator.standalone en iOS) la sesión aguanta cerrar y
//     abrir la app. En el navegador, como siempre: se cierra al salir.
//   · Límite: 12 h desde el último inicio de sesión con contraseña, o hasta
//     acabar el partido en curso de esa cuenta en el aparato.
//   · SuperAdmin excluido: su sesión sigue siendo de sessionStorage.
//
//  Funciones PURAS (sin Firebase ni DOM directos) para poder ejecutarlas en el
//  guard: scripts/test_abrir_y_empezar_sin_red.js. Las usa firebase-init.js.
//  Script CLÁSICO: tiene que existir antes de que el módulo firebase-init.js
//  (diferido) cree Auth.
// ══════════════════════════════════════════════════════════════════════════
(function () {
    'use strict';
    if (typeof window === 'undefined' || window.cronosSesionApp) return;

    var LIMITE_MS = 12 * 60 * 60 * 1000;          // 12 h
    var RANURA_VIVA_MS = 3 * 60 * 60 * 1000;      // una ranura sin guardar en 3 h está abandonada
    var BASE = 'cronos_active_match_v2::';
    var FIN = 'cronos_active_match_v2_finished::';

    // ¿Se está ejecutando como app instalada? Falla hacia «navegador»: ante la
    // duda, la sesión corta de siempre.
    function esAppInstalada(w) {
        w = w || window;
        try {
            if (typeof w.matchMedia === 'function' &&
                w.matchMedia('(display-mode: standalone)').matches) return true;
        } catch (e) {}
        try { if (w.navigator && w.navigator.standalone === true) return true; } catch (e) {}
        return false;
    }

    // `ultimoInicio` = user.metadata.lastSignInTime (lo guarda Firebase con la
    // sesión, así que se sabe también sin red). Sin hora válida, caducada.
    function caducada(ultimoInicio, ahora, hayPartido) {
        var t = Date.parse(ultimoInicio || '');
        if (!isFinite(t) || t <= 0) return true;
        if ((Number(ahora) || Date.now()) - t <= LIMITE_MS) return false;
        return !hayPartido;
    }

    function esSuperAdmin(claims) {
        return !!(claims && claims.role === 'superadmin');
    }

    // v868 · Los claims del token GUARDADO, sin red (aunque haya caducado).
    // Sólo sirven para decidir dónde se guarda la sesión. null si no se lee.
    function claimsDelToken(jwt) {
        try {
            var p = String(jwt || '').split('.')[1];
            if (!p) return null;
            p = p.replace(/-/g, '+').replace(/_/g, '/');
            while (p.length % 4) p += '=';
            if (typeof atob !== 'function') return null;
            var o = JSON.parse(atob(p));
            return (o && typeof o === 'object') ? o : null;
        } catch (e) { return null; }
    }

    // ¿Hay en este aparato un partido EN CURSO de esta cuenta? Lee las claves
    // REALES de localStorage (`…::<id>@<uid>`, v720), porque al arrancar aún
    // no hay perfil cargado y el envoltorio de local-uid.js no sabe el uid.
    // `alm` = { claves(): string[], lee(k): string|null } (sustituible en el guard).
    function hayPartidoEnCurso(uid, alm, ahora) {
        if (!uid) return false;
        alm = alm || _almacenReal();
        if (!alm) return false;
        var ref = Number(ahora) || Date.now();
        var suf = '@' + uid;
        var claves = [];
        try { claves = alm.claves() || []; } catch (e) { return false; }
        for (var i = 0; i < claves.length; i++) {
            var k = claves[i];
            if (k.indexOf(BASE) !== 0 || k.slice(-suf.length) !== suf) continue;
            var id = k.slice(BASE.length, k.length - suf.length);
            if (alm.lee(FIN + id + suf)) continue;
            var st = null;
            try { st = JSON.parse(alm.lee(k) || 'null'); } catch (e) { st = null; }
            if (!st || !st.savedAt) continue;
            if (st.ownerUid && String(st.ownerUid) !== String(uid)) continue;
            if (st.matchPhase === 'finished' || st.matchPhase === 'idle') continue;
            var t = Date.parse(st.savedAt);
            if (!isFinite(t) || ref - t > RANURA_VIVA_MS) continue;
            return true;
        }
        return false;
    }

    function _almacenReal() {
        try {
            var ls = window.localStorage;
            var orig = window._cronosLocalOriginal;   // sin el envoltorio de v720
            return {
                claves: function () { return Object.keys(ls); },
                lee: function (k) { return orig ? orig.getItem.call(ls, k) : ls.getItem(k); },
            };
        } catch (e) { return null; }
    }

    // ══════════════════════════════════════════════════════════════════════
    //  📴 v871 · ABRIR Y TRABAJAR SIN RED CON LA SESIÓN GUARDADA
    // ══════════════════════════════════════════════════════════════════════
    //  3ª prueba de campo (E3, 28-11, testeo v870): reabierta sin red, la
    //  sesión SEGUÍA viva, pero `checkAuthorization` leía el perfil con un
    //  tope de 4 s; sin red Firestore tarda más en caer a su caché, se agotaba
    //  el tope, tres reintentos y se quedaba en la pantalla de acceso con
    //  «Sin conexión. Tu sesión sigue abierta…». Bloqueado con la sesión viva.
    //
    //  DECISIÓN DEL TITULAR (28-11): en la app instalada, sin red, se entra con
    //  el perfil VERIFICADO en el servidor como mucho 12 h antes (el mismo
    //  límite que la sesión), y se revalida contra el servidor al volver la
    //  red (firebase-init.js, evento `online`). SuperAdmin y navegador, no.

    // Copia propia del perfil verificado, por si la caché de Firestore no lo
    // tiene (caché en memoria, o borrada). La clave lleva el dueño explícito
    // (`@uid`): la envoltura de local-uid.js no la toca ni la cruza con otra
    // cuenta. `alm` = Storage sustituible en el guard.
    var PERFIL_PREFIJO = 'cronos_perfil_verificado@';
    function guardaPerfil(uid, datos, ahora, alm) {
        if (!uid || !datos) return false;
        try {
            (alm || window.localStorage).setItem(PERFIL_PREFIJO + uid,
                JSON.stringify({ guardadoEn: Number(ahora) || Date.now(), datos: datos }));
            return true;
        } catch (e) { return false; }
    }
    function leePerfil(uid, ahora, alm) {
        if (!uid) return null;
        try {
            var r = JSON.parse((alm || window.localStorage).getItem(PERFIL_PREFIJO + uid) || 'null');
            if (!r || !r.datos || !r.guardadoEn) return null;
            if ((Number(ahora) || Date.now()) - Number(r.guardadoEn) > LIMITE_MS) return null;
            return r.datos;
        } catch (e) { return null; }
    }

    // El perfil SIN preguntar al servidor: primero la caché de Firestore
    // (`getDocFromCache`, instantáneo; lanza si no está), después la copia
    // propia. Devuelve { snap, fuente } con la forma que usa checkAuthorization
    // (exists / data / metadata.fromCache) o null.
    async function perfilLocal(fa, ref, uid, ahora, alm) {
        try {
            if (fa && typeof fa.getDocFromCache === 'function' && ref) {
                var s = await fa.getDocFromCache(ref);
                if (s && typeof s.exists === 'function' && s.exists()) {
                    return { snap: s, fuente: 'caché de Firestore' };
                }
            }
        } catch (e) { /* no está en la caché: se prueba la copia propia */ }
        var datos = leePerfil(uid, ahora, alm);
        if (datos) {
            return {
                snap: { exists: function () { return true; }, data: function () { return datos; },
                        metadata: { fromCache: true } },
                fuente: 'copia propia (verificada < 12 h)',
            };
        }
        return null;
    }

    // ── Registro del arranque (diagnóstico, sólo lectura humana) ───────────
    //  En el iPad no hay consola. Se guardan los 3 últimos arranques: si es la
    //  app instalada, si había red, dónde estaba la sesión, de dónde salió el
    //  perfil y en qué acabó. SIN correo ni nombres (uid recortado). En testeo
    //  se ve tocando el sello de versión (index.html).
    var DIAG_CLAVE = 'cronos_diag_arranque@dispositivo';
    var _diag = null;
    function _hayClave(st, prefijo) {
        try {
            for (var i = 0; i < st.length; i++) {
                var k = st.key(i);
                if (k && k.indexOf(prefijo) === 0) return true;
            }
        } catch (e) {}
        return false;
    }
    function _dondeSesion() {
        if (_hayClave(window.localStorage, 'firebase:authUser:')) return 'guardada (permanente)';
        if (_hayClave(window.sessionStorage, 'firebase:authUser:')) return 'de pestaña (muere al cerrar)';
        return 'ninguna';
    }
    function _diagGuarda() {
        try {
            var ls = window.localStorage;
            var lista = [];
            try { lista = JSON.parse(ls.getItem(DIAG_CLAVE) || '[]') || []; } catch (e) { lista = []; }
            if (!Array.isArray(lista)) lista = [];
            if (lista.length && lista[0] && lista[0].id === _diag.id) lista[0] = _diag;
            else lista.unshift(_diag);
            ls.setItem(DIAG_CLAVE, JSON.stringify(lista.slice(0, 3)));
        } catch (e) {}
    }
    // ⚠️ NUNCA puede tumbar la carga del módulo (de él depende la sesión).
    function _diagInicia() {
        try {
            var red = true;
            try { red = !(window.navigator && window.navigator.onLine === false); } catch (e) {}
            _diag = { id: String(Date.now()), inicio: new Date().toISOString(),
                      appInstalada: esAppInstalada(), red: red,
                      sesion: _dondeSesion(), pasos: [], final: '' };
            _diagGuarda();
        } catch (e) {
            _diag = { id: '0', inicio: '', appInstalada: false, red: true, sesion: '?', pasos: [], final: '' };
        }
    }
    var diag = {
        paso: function (nombre, detalle) {
            try {
                if (!_diag) _diagInicia();
                _diag.pasos.push({ ms: (Date.now() - Date.parse(_diag.inicio)) || 0, paso: String(nombre),
                                   detalle: String(detalle == null ? '' : detalle).slice(0, 140) });
                if (_diag.pasos.length > 30) _diag.pasos = _diag.pasos.slice(-30);
                _diagGuarda();
            } catch (e) {}
        },
        fin: function (resultado) {
            try {
                if (!_diag) _diagInicia();
                _diag.final = String(resultado || '').slice(0, 160);
                diag.paso('FIN', _diag.final);
            } catch (e) {}
        },
        texto: function () {
            var lista = [];
            try { lista = JSON.parse(window.localStorage.getItem(DIAG_CLAVE) || '[]') || []; } catch (e) {}
            if (!lista.length) return 'Sin arranques registrados todavía.';
            return lista.map(function (r, i) {
                return (i === 0 ? '▶ ÚLTIMO ARRANQUE' : '· Anterior') + ' — ' + (r.inicio || '').replace('T', ' ').slice(0, 19) + ' UTC\n' +
                    'App instalada: ' + (r.appInstalada ? 'sí' : 'NO (navegador)') +
                    ' · Red al abrir: ' + (r.red ? 'sí' : 'NO') + '\n' +
                    'Sesión al abrir: ' + r.sesion + '\n' +
                    (r.pasos || []).map(function (p) { return '  +' + (p.ms / 1000).toFixed(1) + ' s · ' + p.paso + (p.detalle ? ': ' + p.detalle : ''); }).join('\n') +
                    '\nResultado: ' + (r.final || '(sin terminar)');
            }).join('\n\n');
        },
        ver: function () {
            try { window.alert(diag.texto()); } catch (e) {}
        },
    };
    _diagInicia();

    window.cronosSesionApp = {
        LIMITE_MS: LIMITE_MS,
        esAppInstalada: esAppInstalada,
        caducada: caducada,
        esSuperAdmin: esSuperAdmin,
        claimsDelToken: claimsDelToken,
        hayPartidoEnCurso: hayPartidoEnCurso,
        guardaPerfil: guardaPerfil,
        leePerfil: leePerfil,
        perfilLocal: perfilLocal,
        diag: diag,
    };
})();
