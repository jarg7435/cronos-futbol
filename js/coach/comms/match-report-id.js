// ════════════════════════════════════════════════════════════════════
//  js/coach/comms/match-report-id.js · El id de los informes de UN partido
//  (v872)
//
//  Lo usan los TRES flujos de despacho: el automático al terminar
//  (match-reports-auto.js), el manual (match-reports-send.js) y el informe
//  colectivo (collective-report.js). Antes cada uno armaba el id a mano con
//  el mismo código copiado.
//
//  🔴 EL DEFECTO QUE CIERRA (prueba de campo 30-11, testeo v871): el id era
//  `match_{uid}_{fecha}_{rival}_{H}x{A}`. Dos partidos del mismo entrenador
//  el mismo día, contra el mismo rival (o «rival», sin nombre) y con el mismo
//  marcador daban el MISMO id, y los informes del segundo sobrescribían los
//  del primero (y su `finished_index`). Venía de mucho antes de v865.
//
//  ✅ CON PARTIDO EN DIRECTO se añade al final el id del directo
//  (`liveMatchId`, p. ej. `regional-b-30112026-toe4-2345`): es único por
//  partido y estable durante todo él —también tras recargar—, así que los
//  tres flujos y los reintentos siguen cayendo en los MISMOS documentos (que
//  es lo que evita duplicar informes a las familias).
//  SIN DIRECTO (modo sin sincronización) queda el formato de siempre.
//
//  ⚠️ El principio `match_{uid}_{fecha}` NO puede cambiar: «Mis Informes» y
//  el panel de Dirección ordenan por `__name__` (individual-reports.js).
//  ⚠️ Los informes antiguos no se tocan: quien los lee usa el CAMPO `matchId`
//  guardado en cada documento y nunca recalcula el id.
//  ⚠️ El informe MANUAL (manual-report.js, `_manual`) tiene su propia clave a
//  propósito y no pasa por aquí.
//  Lo vigila scripts/test_id_informes_por_partido.js.
// ════════════════════════════════════════════════════════════════════
(function () {
    'use strict';

    function _slugRival(rival) {
        return String(rival || 'rival').replace(/[^a-z0-9]/gi, '_').toLowerCase().slice(0, 20);
    }

    function _limpiaLiveId(liveId) {
        return String(liveId || '').replace(/[^A-Za-z0-9_-]/g, '_');
    }

    /**
     * @param {{uid:string, fecha:string, rival:string, local:(number|string),
     *          visitante:(number|string), liveId?:(string|null)}} o
     * @returns {string}
     */
    function cronosIdInformesPartido(o) {
        o = o || {};
        var base = 'match_' + String(o.uid || '') + '_' + String(o.fecha || '') + '_' +
            _slugRival(o.rival) + '_' + String(o.local) + 'x' + String(o.visitante);
        var live = _limpiaLiveId(o.liveId);
        return live ? (base + '_' + live) : base;
    }

    window.cronosIdInformesPartido = cronosIdInformesPartido;
})();
