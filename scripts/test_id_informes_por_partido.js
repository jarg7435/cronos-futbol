// ────────────────────────────────────────────────────────────────────────────
// test_id_informes_por_partido.js · Cada partido, sus propios informes (v872)
//
// PRUEBA DE CAMPO 30-11 (testeo v871, VALIDACION §4): dos partidos del mismo
// entrenador el mismo día, contra «rival» (sin nombre) y los dos 2-0
// (`regional-b-30112026-toe4-2345` y `…-2350`). Los 38 informes del segundo
// SOBRESCRIBIERON los del primero, y también su `finished_index`: el id era
// `match_{uid}_{fecha}_{rival}_{H}x{A}` y salía IGUAL. Defecto anterior a
// v865 (también en producción v863).
//
// Y un segundo defecto del mismo sitio: `window._cronosLastAutoDispatchMatchId`
// (el id del último despacho automático, que reutilizan el envío manual y el
// informe colectivo) NO se soltaba al empezar un partido nuevo. «Enviar
// informe» en el partido 2 antes de su despacho automático escribía sobre los
// informes del partido 1, aunque rival y marcador fueran distintos.
//
// DECISIÓN (01-12, aprobada por el titular): UNA función que forma el id
// (js/coach/comms/match-report-id.js), usada por los TRES flujos de despacho;
// con partido en directo se le añade al final el id del directo (único y
// estable durante todo el partido, también tras recargar); sin directo, el
// formato de siempre. El principio `match_{uid}_{fecha}` no cambia porque
// «Mis Informes» ordena por `__name__`. Los informes antiguos no se tocan: los
// lectores usan el CAMPO `matchId`, nunca recalculan el id.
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

const HELPER = 'js/coach/comms/match-report-id.js';
const UID = 'HaUCgybq4tdkzvnu7f2RC086Hw33';
const FECHA = '2026-11-30';

console.log('── Cada partido, sus propios informes (v872) ──\n');

// ═══════════ PARTE 1 · la función común (se EJECUTA) ═══════════
console.log('── PARTE 1 · ' + HELPER + ' (se ejecuta) ──');
const SRC = leer(HELPER);
ok('1a · existe ' + HELPER, SRC.length > 0);
let idDe = null;
{
    const win = {};
    const sb = { window: win, console: { log() {}, warn() {} }, String, Number, Object, Array, JSON };
    vm.createContext(sb);
    try { vm.runInContext(SRC, sb); idDe = win.cronosIdInformesPartido; } catch (e) { console.log('       ' + e.message); }
}
ok('1b · publica window.cronosIdInformesPartido', typeof idDe === 'function');
const llama = (o) => { try { return idDe(o); } catch (e) { return 'ERROR ' + e.message; } };
if (typeof idDe === 'function') {
    const base = { uid: UID, fecha: FECHA, rival: '', local: 2, visitante: 0 };
    const p1 = llama(Object.assign({}, base, { liveId: 'regional-b-30112026-toe4-2345' }));
    const p2 = llama(Object.assign({}, base, { liveId: 'regional-b-30112026-toe4-2350' }));
    ok('1c · [CASO 30-11] mismo día, rival y marcador, OTRO directo → ids DISTINTOS', p1 !== p2, p1 + ' | ' + p2);
    ok('1d · y por tanto los documentos de informe también (`{id}_coach_p1`)', (p1 + '_coach_p1') !== (p2 + '_coach_p1'));
    const p1b = llama(Object.assign({}, base, { liveId: 'regional-b-30112026-toe4-2345' }));
    ok('1e · mismo partido, misma llamada → MISMO id (los 3 flujos y las recargas no duplican)', p1 === p1b, p1 + ' | ' + p1b);
    const antiguo = 'match_' + UID + '_' + FECHA + '_rival_2x0';
    ok('1f · sin directo → el formato de SIEMPRE, idéntico', llama(base) === antiguo, llama(base));
    ok('1g · liveId null o vacío → igual que sin directo',
        llama(Object.assign({}, base, { liveId: null })) === antiguo && llama(Object.assign({}, base, { liveId: '' })) === antiguo);
    ok('1h · con directo EMPIEZA por el formato de siempre + «_» (el orden por __name__ no cambia)',
        p1.indexOf(antiguo + '_') === 0, p1);
    ok('1i · con directo lleva el id del directo', p1.indexOf('regional-b-30112026-toe4-2345') > 0, p1);
    const raro = llama(Object.assign({}, base, { liveId: 'a/b c?#..x' }));
    ok('1j · nunca mete «/» ni caracteres raros (id de documento válido)', /^[A-Za-z0-9_-]+$/.test(raro), raro);
    ok('1k · el rival se normaliza como siempre (no alfanumérico → «_», minúsculas, 20 car.)',
        llama({ uid: UID, fecha: FECHA, rival: 'C.D. Agüimes Juvenil "A" 2026', local: 6, visitante: 1 })
            === 'match_' + UID + '_' + FECHA + '_' + 'C.D. Agüimes Juvenil "A" 2026'.replace(/[^a-z0-9]/gi, '_').toLowerCase().slice(0, 20) + '_6x1');
    ok('1l · el marcador sale como «HxA» también con textos («2», «0»)',
        llama({ uid: UID, fecha: FECHA, rival: 'x', local: '2', visitante: '0' }) === 'match_' + UID + '_' + FECHA + '_x_2x0');
}

// ═══════════ PARTE 2 · se carga antes que los tres flujos ═══════════
console.log('\n── PARTE 2 · index.html y sw.js ──');
const IDX = leer('index.html');
const pos = (f) => IDX.search(new RegExp('<script[^>]+src="' + f.replace(/\./g, '\\.') + '(\\?[^"]*)?"'));
const pH = pos(HELPER);
ok('2a · index.html carga ' + HELPER, pH > 0);
['js/coach/comms/collective-report.js', 'js/coach/comms/match-reports-send.js', 'js/coach/comms/match-reports-auto.js'].forEach((f, i) => {
    ok('2' + 'bcd'[i] + ' · … ANTES de ' + f, pH > 0 && pos(f) > pH);
});
ok('2e · sw.js lo precarga (ASSETS): sin red el despacho también lo necesita',
    (() => { const sw = leer('sw.js'); const i = sw.search(/const\s+ASSETS\s*=\s*\[/); const j = sw.indexOf('];', i);
             return i > 0 && sw.slice(i, j).split(/\r?\n/).some(l => l.trim() === "'./" + HELPER + "',"); })());

// ═══════════ PARTE 3 · los tres flujos usan la función común ═══════════
console.log('\n── PARTE 3 · los tres flujos de despacho ──');
const FLUJOS = [
    ['js/coach/comms/match-reports-auto.js', 1],
    ['js/coach/comms/match-reports-send.js', 2],
    ['js/coach/comms/collective-report.js', 1],
];
FLUJOS.forEach(([f, n], i) => {
    const t = sinCom(leer(f));
    const usos = (t.match(/cronosIdInformesPartido\s*\(/g) || []).length;
    ok('3' + 'abc'[i] + ' · ' + path.basename(f) + ' llama a cronosIdInformesPartido (≥' + n + ')', usos >= n, 'usos: ' + usos);
    ok('3' + 'abc'[i] + '2 · ' + path.basename(f) + ' ya NO arma el id a mano (`match_${me.uid}_…`)',
        !/`match_\$\{me\.uid\}_/.test(t));
    ok('3' + 'abc'[i] + '3 · ' + path.basename(f) + ' le pasa el id del directo (liveMatchId con typeof)',
        /cronosIdInformesPartido\s*\([\s\S]{0,400}?typeof\s+liveMatchId/.test(t) || /typeof\s+liveMatchId[\s\S]{0,400}?cronosIdInformesPartido\s*\(/.test(t));
});

// ═══════════ PARTE 4 · partido nuevo = suelta el id del anterior ═══════════
console.log('\n── PARTE 4 · al empezar un partido se suelta el id del despacho anterior ──');
// Cada sitio que suelta la marca de despacho por PARTIDO NUEVO
// (`_cronosLastDispatchedMatch = null`) tiene que soltar también el id.
[
    'js/match/live/sync.js',
    'js/core/app-init.js',
    'js/match/events/movement-log.js',
    'js/ai/import.js',
].forEach((f, i) => {
    const t = sinCom(leer(f));
    const marca = t.search(/window\._cronosLastDispatchedMatch\s*=\s*null/);
    const cerca = marca >= 0 ? t.slice(Math.max(0, marca - 600), marca + 600) : '';
    ok('4' + 'abcd'[i] + ' · ' + f + ': junto a la marca, también `_cronosLastAutoDispatchMatchId = null`',
        marca >= 0 && /window\._cronosLastAutoDispatchMatchId\s*=\s*null/.test(cerca));
});

console.log('\n' + pass + ' PASS / ' + fail + ' FAIL');
process.exit(fail ? 1 : 0);
