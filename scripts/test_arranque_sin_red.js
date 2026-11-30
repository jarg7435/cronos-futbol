// ────────────────────────────────────────────────────────────────────────────
// test_arranque_sin_red.js · Reabrir la app instalada SIN RED y seguir (v871)
//
// 3ª PRUEBA DE CAMPO (E3, 28-11, testeo v870, VALIDACION §4): cerrada la app
// sin red y reabierta desde el icono, salió la pantalla de acceso. La sesión
// seguía viva: `checkAuthorization` leía el perfil con tope de 4 s, Firestore
// tarda más en darse por desconectado y caer a su caché, tres reintentos y
// «Sin conexión. Tu sesión sigue abierta…» con el formulario delante.
//
// DECISIÓN DEL TITULAR (28-11): en la app instalada y sin red se entra con el
// perfil LOCAL (caché de Firestore o copia propia VERIFICADA en el servidor
// en las últimas 12 h) y se revalida al volver la red. Navegador y SA, no.
// Además: «Recuperar partido» sin red no espera 12 s a la nube, y un registro
// del arranque (sello de testeo) para no diagnosticar a ciegas en el iPad.
// ────────────────────────────────────────────────────────────────────────────
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
let fail = 0, pass = 0;
const ok = (name, cond, extra) => {
    if (cond) { pass++; console.log('PASS ' + name); }
    else { fail++; console.log('FAIL ' + name); if (extra !== undefined) console.log('       ' + String(extra).slice(0, 260)); }
};
const leer = (f) => { try { return fs.readFileSync(path.join(ROOT, f), 'utf8'); } catch (e) { return ''; } };
const sinCom = (t) => t.replace(/\/\*[\s\S]*?\*\//g, '')
    .split(/\r?\n/).map(l => l.replace(/^\s*\/\/.*$/, '')).join('\n');
const H = 3600 * 1000;
const AHORA = Date.parse('2026-11-28T18:00:00Z');

// Storage de mentira (localStorage / sessionStorage)
function almacen(ini) {
    const m = Object.assign({}, ini || {});
    return {
        _m: m,
        get length() { return Object.keys(m).length; },
        key: (i) => Object.keys(m)[i] || null,
        getItem: (k) => (k in m ? m[k] : null),
        setItem: (k, v) => { m[k] = String(v); },
        removeItem: (k) => { delete m[k]; },
    };
}

(async () => {
console.log('── Reabrir sin red y seguir trabajando (v871) ──\n');

// ═══════════ PARTE 1 · sesion-app.js: el perfil local y el registro ═══════════
console.log('── PARTE 1 · js/services/auth/sesion-app.js (se EJECUTA) ──');
const MOD = leer('js/services/auth/sesion-app.js');
const ls = almacen({ 'firebase:authUser:KEY:[DEFAULT]': JSON.stringify({ uid: 'u1' }) });
const ss = almacen();
let S = null;
{
    const win = { localStorage: ls, sessionStorage: ss, navigator: { onLine: false, standalone: true },
                  matchMedia: () => ({ matches: true }), alert: () => {} };
    const sb = { window: win, console: { log() {}, warn() {} }, Date, JSON, Number, String, Object, Array, isFinite, Promise };
    vm.createContext(sb);
    try { vm.runInContext(MOD, sb); S = win.cronosSesionApp; } catch (e) { console.log('       ' + e.message); }
}
ok('1a · publica perfilLocal / guardaPerfil / leePerfil / diag',
   !!(S && typeof S.perfilLocal === 'function' && typeof S.guardaPerfil === 'function' &&
      typeof S.leePerfil === 'function' && S.diag && typeof S.diag.fin === 'function'));
if (S && typeof S.guardaPerfil === 'function') {
    const alm = almacen();
    const PERFIL = { role: 'user', clubId: 'c1', allRoles: [{ role: 'coach', clubId: 'c1', isAuthorized: true, status: 'active' }] };
    S.guardaPerfil('u1', PERFIL, AHORA, alm);
    const clave = Object.keys(alm._m)[0] || '';
    ok('1b · la copia lleva el DUEÑO en la clave (no se cruza entre cuentas)', clave === 'cronos_perfil_verificado@u1', clave);
    ok('1c · se lee dentro de las 12 h', JSON.stringify(S.leePerfil('u1', AHORA + 11 * H, alm)) === JSON.stringify(PERFIL));
    ok('1d · ⚠️ caduca pasadas 12 h (como la sesión)', S.leePerfil('u1', AHORA + 12 * H + 1, alm) === null);
    ok('1e · otra cuenta no la ve', S.leePerfil('u2', AHORA, alm) === null);

    // perfilLocal: caché de Firestore primero, copia propia después.
    const snapCache = { exists: () => true, data: () => ({ role: 'cache' }), metadata: { fromCache: true } };
    const r1 = await S.perfilLocal({ getDocFromCache: async () => snapCache }, {}, 'u1', AHORA, alm);
    ok('1f · con el perfil en la caché de Firestore, sale de ahí',
       !!r1 && r1.snap === snapCache && /caché/.test(r1.fuente), r1 && r1.fuente);
    const r2 = await S.perfilLocal({ getDocFromCache: async () => { throw new Error('not in cache'); } }, {}, 'u1', AHORA, alm);
    ok('1g · sin caché, la copia propia (verificada < 12 h)',
       !!r2 && r2.snap.exists() && r2.snap.data().clubId === 'c1' && r2.snap.metadata.fromCache === true && /copia/.test(r2.fuente),
       r2 && r2.fuente);
    const r3 = await S.perfilLocal({ getDocFromCache: async () => { throw new Error('x'); } }, {}, 'u1', AHORA + 13 * H, alm);
    ok('1h · ⚠️ sin caché y con la copia caducada: null (no se entra a ciegas)', r3 === null);
    const r4 = await S.perfilLocal({ getDocFromCache: async () => ({ exists: () => false }) }, {}, 'u9', AHORA, alm);
    ok('1i · documento ausente en caché y sin copia: null', r4 === null);
}
if (S && S.diag) {
    S.diag.paso('verificar cuenta', 'SIN red (app instalada): perfil local');
    S.diag.fin('entró SIN RED con el perfil local');
    const raw = ls.getItem('cronos_diag_arranque@dispositivo') || '';
    let lista = []; try { lista = JSON.parse(raw); } catch (e) {}
    ok('1j · el registro del arranque se guarda (clave del dispositivo)', Array.isArray(lista) && lista.length >= 1, raw.slice(0, 120));
    const r = lista[0] || {};
    ok('1k · anota app instalada, red y dónde estaba la sesión',
       r.appInstalada === true && r.red === false && /guardada/.test(r.sesion || ''), JSON.stringify(r).slice(0, 200));
    ok('1l · y el resultado final', /SIN RED/.test(r.final || ''), r.final);
    ok('1m · el texto para el sello lo explica', /App instalada: sí/.test(S.diag.texto()) && /Resultado:/.test(S.diag.texto()));
    for (let i = 0; i < 5; i++) { S.diag.fin('x' + i); }
    ok('1n · el registro no crece sin fin (máx. 3 arranques, 30 pasos)',
       JSON.parse(ls.getItem('cronos_diag_arranque@dispositivo')).length <= 3 &&
       JSON.parse(ls.getItem('cronos_diag_arranque@dispositivo'))[0].pasos.length <= 30);
}
{
    // Un entorno sin nada (como el de otros guards): el módulo NO puede caerse.
    const sb = { window: {}, console: { log() {}, warn() {} }, Date, JSON, Number, String, Object, Array, isFinite };
    vm.createContext(sb);
    let bien = true; try { vm.runInContext(MOD, sb); } catch (e) { bien = false; }
    ok('1o · ⚠️ sin localStorage ni Math el módulo carga igual (de él depende la sesión)', bien && !!sb.window.cronosSesionApp);
}

// ═══════════ PARTE 2 · auth.js: checkAuthorization sin red ═══════════
console.log('\n── PARTE 2 · js/services/auth.js · checkAuthorization ──');
const AUTH = sinCom(leer('js/services/auth.js'));
const iIni = AUTH.indexOf('export async function checkAuthorization(user)');
const CA = iIni === -1 ? '' : AUTH.slice(iIni, AUTH.indexOf('\n}\n', iIni));
const iSinRed = CA.indexOf('const _sinRedApp');
ok('2a · decide «sin red en la app instalada» (navigator.onLine === false) y excluye al SA',
   iSinRed !== -1 && /_enApp\s*=\s*!!\(_SAPP[\s\S]{0,200}esAppInstalada\(\)\s*&&\s*!SUPERADMIN_EMAILS\.includes\(user\.email\)/.test(CA) &&
   /_sinRedApp\s*=\s*_enApp\s*&&\s*navigator\.onLine\s*===\s*false/.test(CA));
const iLocal = CA.indexOf('if (_sinRedApp) {');
const iServ  = CA.indexOf('fa.getDoc(ref)');
ok('2b · 🔑 sin red, el perfil local va ANTES de preguntar al servidor',
   iLocal !== -1 && iServ !== -1 && iLocal < iServ && /_SAPP\.perfilLocal\(fa,\s*ref,\s*user\.uid\)/.test(CA.slice(iLocal, iServ)));
ok('2c · y la lectura del servidor no se hace si ya hay perfil (bucle con `!snap`)',
   /for \(let intento = 0; !snap; intento\+\+\)/.test(CA));
ok('2d · sin perfil local: aviso, SIN entrar (SEC-M08)',
   /if \(!_loc\) \{[\s\S]{0,400}showAuthError\([\s\S]{0,300}return;/.test(CA.slice(iLocal, iServ)));
ok('2e · si el servidor no responde (con red), el perfil local antes de aparcar en el login — sólo app instalada',
   /if \(!_esPermisos && _enApp\) \{[\s\S]{0,200}_SAPP\.perfilLocal/.test(CA));
ok('2f · la copia propia se renueva SÓLO con un perfil del servidor (no de caché)',
   /_enApp && !window\._cronosArranqueSinRed && snap && snap\.exists\(\) &&\s*!\(snap\.metadata && snap\.metadata\.fromCache\)\)[\s\S]{0,80}_SAPP\.guardaPerfil\(user\.uid, snap\.data\(\)\)/.test(CA));
ok('2g · sin red, la suspensión se mira en la caché (sin tope esperaba al servidor)',
   /_susp = _sinRedApp\s*\?\s*await window\.CronosSuspension\.leerPropia\(user\.uid, \{ soloCache: true \}\)/.test(CA));
ok('2h · sin red no se calienta el token (3 s esperando a nadie)',
   /typeof user\.getIdToken === 'function' && !_sinRedApp/.test(CA));
ok('2i · ⚠️ con el perfil local NO se reescribe allRoles (subiría datos viejos al volver la red)',
   /if \(needsRoleSync\) \{[\s\S]{0,40}if \(!\(typeof window !== 'undefined' && window\._cronosArranqueSinRed\)\) fa\.setDoc\(ref, \{ allRoles \}/.test(CA));
ok('2j · y se omiten la auto-activación y la limpieza de roles (8 s cada una)',
   /if \(window\._cronosArranqueSinRed\) throw new Error\([^)]*auto-activaci/.test(CA) &&
   /if \(window\._cronosArranqueSinRed\) throw new Error\([^)]*limpieza de roles/.test(CA));
ok('2k · showAuthError deja constancia en el registro del arranque',
   /export function showAuthError\(msg\) \{[\s\S]{0,400}cronosSesionApp\.diag\.fin\(/.test(AUTH));
const SUSP = sinCom(leer('js/shared/suspension.js'));
ok('2l · suspension.js: con soloCache usa getDocFromCache',
   /async function leerPropia\(uid, opts\)/.test(SUSP) && /opts && opts\.soloCache[\s\S]{0,120}getDocFromCache\(ref\)/.test(SUSP));

// ═══════════ PARTE 3 · firebase-init.js ═══════════
console.log('\n── PARTE 3 · js/services/firebase-init.js ──');
const FI = sinCom(leer('js/services/firebase-init.js'));
ok('3a · importa getDocFromCache del SDK', /getDocFromServer, getDocFromCache, setDoc/.test(FI));
const iExp = FI.indexOf('window._cronos_auth = {');
ok('3b · y lo publica en window._cronos_auth', iExp !== -1 && /getDocFromCache,/.test(FI.slice(iExp, iExp + 700)));
ok('3c · al volver la red, la revalidación contra el servidor sigue y retira la marca de «sin red»',
   /addEventListener\('online'[\s\S]{0,400}getDocFromServer\(doc\(db, 'users', u\.uid\)\)[\s\S]{0,2600}window\._cronosArranqueSinRed = false/.test(FI));

// ═══════════ PARTE 4 · recuperar el partido sin red ═══════════
console.log('\n── PARTE 4 · js/core/setup-modal.js ──');
const SM = sinCom(leer('js/core/setup-modal.js'));
const iSinNube = SM.indexOf("code: 'cronos/sin-red'");
const iTope = SM.indexOf('const snap = await _recuperarConTope((async () => {');
ok('4a · sin red, la lista de «Recuperar» NO espera a la nube (va a los del aparato)',
   iSinNube !== -1 && iTope !== -1 && iSinNube < iTope && /navigator\.onLine === false\) \{\s*throw/.test(SM.slice(iSinNube - 200, iSinNube)));
ok('4b · retomar desde la nube tiene tope (no «Cargando…» para siempre)',
   /_recuperarConTope\(getDoc\(doc\(fa\.db, 'live_matches', matchId\)\), _RECUPERAR_TOPE_MS\)/.test(SM));
ok('4c · retomar del aparato sigue sin pedir nada a la red',
   /function _doResumeLocalMatch\(slotId\) \{[\s\S]{0,300}_restoreActiveMatch\(\)/.test(SM) &&
   !/function _doResumeLocalMatch[\s\S]{0,300}getDoc/.test(SM));

// ═══════════ PARTE 5 · lo que ve el entrenador ═══════════
console.log('\n── PARTE 5 · avisos y registro ──');
const RL = sinCom(leer('js/services/auth/role-launch.js'));
ok('5a · al entrar sin red se avisa «📴 … trabajando en este dispositivo»',
   /export async function enterApp\(\) \{[\s\S]{0,900}_cronosArranqueSinRed[\s\S]{0,500}📴 Sin conexión/.test(RL));
const IX = leer('index.html');
const iTest = IX.indexOf("location.hostname.indexOf('cronos-futbol-test') === 0");
const bloqueTest = iTest === -1 ? '' : IX.slice(iTest, IX.indexOf('} catch', iTest));
ok('5b · el sello enseña el registro SÓLO en testeo (en producción sigue sin recibir toques)',
   /pointerEvents = 'auto'/.test(bloqueTest) && /diag\.ver\(\)/.test(bloqueTest) &&
   (IX.match(/pointerEvents = 'auto'/g) || []).length === 1);

console.log('\n────────────────────────────────────────────');
console.log('Resultado: ' + pass + '/' + (pass + fail) + (fail ? '  ❌ ' + fail + ' FALLOS' : '  ✅'));
process.exit(fail ? 1 : 0);
})().catch(e => { console.error('ERROR FATAL:', e); process.exit(1); });
