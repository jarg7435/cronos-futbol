// ════════════════════════════════════════════════════════════════════
//  CHRONOS FÚTBOL · Despacho AUTOMÁTICO de informes de partido
//  Extraído de js/coach/comms/panel.js (auditoría 2026-07-22, paso 6b, el
//  ÚLTIMO del monolito #3). Movimiento MECÁNICO: cero cambios de
//  comportamiento.
//
//  Es la otra mitad del §8. La primera, el camino MANUAL, está en
//  js/coach/comms/match-reports-send.js. Son independientes (cero
//  referencias cruzadas) pero casi simétricas: mismos helpers, mismas
//  colecciones. Si cambias la lógica de envío, mira LAS DOS.
//
//  Contenido:
//    · autoDispatchMatchReports()   — genera y envía todo al terminar el
//      partido, en tres fases: A (staff), B (padres) y C (copia del
//      propio entrenador, marcada con _forCoach).
//    · saveAllMatchReportsInternal() — el orquestador que lo dispara.
//
//  ⚠️ ESTA ES LA MITAD DELICADA. saveAllMatchReportsInternal se ejecuta en
//  CADA ACCIÓN DE JUGADOR durante un partido (js/match/events/
//  player-actions.js) y al persistirlo (js/match/persistence/
//  active-match.js), ambas con guarda typeof. Y autoDispatchMatchReports
//  es lo que hace que las familias reciban el informe. Aquí no hay código
//  muerto que amortigüe un error.
//
//  ⚠️ LO QUE HAY QUE PROTEGER: LOS TRES GUARDS ANTI-DUPLICADO.
//  El bug E4 histórico era "informe individual TRIPLICADO a padres": el
//  fin de partido se dispara desde varias rutas (endMatch manual,
//  terminateMatch por expulsiones, fin automático del crono) y cada una
//  despachaba. Hoy lo impiden:
//   1. El guard PERSISTENTE en localStorage (`cronos_reports_sent_<id>`),
//      que sobrevive a recargas de página.
//   2. La huella EN MEMORIA (window._cronosLastDispatchedMatch),
//      RESERVADA ANTES del await para cerrar la ventana de carrera entre
//      disparos casi simultáneos. No muevas esa línea después del await.
//   3. El matchId DETERMINISTA (uid + fecha + rival + marcador), NO
//      Date.now(). Si fuese aleatorio, cada ejecución crearía documentos
//      nuevos y el padre vería el informe N veces.
//  Los tres los fija scripts/test_match_reports_auto_module.js.
//
//  DEPENDE de panel.js — SIETE helpers, y de nada más de ese archivo:
//    _cGetStaff, _cMatchSubcatFor, _cMyTeamKey, _cResolveClubId,
//    _cStaffThreadId, _cronosResolveParentReportTargets,
//    _parseHistoryForFirestore
//  OJO: NO usa _cFS(); hace su propio import() dinámico del SDK.
//  Y de formatTime, loadEmailConfig, showToast, TEAM_NAMES y los globales
//  léxicos emailConfig / currentMode.
//
//  ⚠️ DEFECTO PREEXISTENTE QUE SE PRESERVA: el catch de
//  saveAllMatchReportsInternal dice "liberar la huella para permitir
//  reintento manual", pero es INALCANZABLE — autoDispatchMatchReports
//  tiene su propio try/catch exterior que se traga cualquier error y sólo
//  hace console.error. Resultado: si el despacho falla, los dos guards se
//  quedan puestos y NO hay reintento posible; los informes de ese partido
//  se pierden en silencio hasta que empiece uno nuevo. Arreglarlo exige
//  propagar el error (o devolver un booleano) y es un cambio de
//  comportamiento, fuera del mandato de esta extracción.
//  Otras dos a tener en cuenta: la preselección del partido
//  (cronos_match_rpt_selection) es de UN SOLO USO, se borra al terminar la
//  fase de padres; y cada padre va en su propio try/catch (FIX v176), así
//  que un fallo con uno no impide el envío al resto — pero ese informe se
//  pierde sin más aviso que un console.
//
//  Test: scripts/test_match_reports_auto_module.js
// ════════════════════════════════════════════════════════════════════

// ── Despacho automático de informes (Interno) ──────────────────────────
async function autoDispatchMatchReports() {
    const me = window._cronosCurrentUser;
    if (!me || !window.players) return;

    try {
        const { setDoc, doc, getDoc, collection, getDocs, query, where, updateDoc, arrayUnion, writeBatch } = await import(
            'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js');
        const db = window._cronos_auth.db;

        // Bug 1 (v174): resolver el clubId desde Firestore si el token no lo trae.
        // Sin clubId, las reglas de cronos_messages/notifications/reports rechazan
        // el envío al staff (director/coordinador) y a los padres.
        const _clubId = await _cResolveClubId(db, me, { doc, getDoc });
        if (_clubId && !me.clubId) me.clubId = _clubId;

        // E3 (punto 2): sin clubId válido, las reglas Firestore
        // (sameClubAsDoc) impiden que el panel de Dirección lea los
        // cronos_player_reports, así que los informes nunca se verían.
        // Avisamos en consola para diagnóstico; el envío continúa porque
        // el entrenador igualmente recibe su copia, pero el staff no podrá leer.
        if (!me.clubId) {
            if(window._CRONOS_DEBUG) if(window._CRONOS_DEBUG) console.warn('[autoDispatch] me.clubId ausente: los informes de staff ' +
                'no serán legibles por coordinadores/directores (reglas Firestore por club).');
        }

        const scoreHome = document.getElementById('score-home')?.textContent || '0';
        const scoreAway = document.getElementById('score-away')?.textContent || '0';
        // 🏠✈️ v707 · EL RIVAL ES EL OTRO LADO, NO «EL VISITANTE».
        // `TEAM_NAMES.away` es el equipo VISITANTE del encuentro, que jugando
        // fuera es el MÍO: los informes salían «vs ARINAGA REGIONAL» contra
        // uno mismo (captura 10358). Mismo criterio que `_cMyTeamKey()`.
        const rivalName = ((typeof window.cronosNombreRival === 'function')
            ? window.cronosNombreRival() : (TEAM_NAMES.away || '')) || 'Rival';
        const matchDate = new Date().toLocaleDateString('es-ES', { weekday:'long', day:'numeric', month:'long' });
        const homePlayers = window.players.filter(p => p.team === _cMyTeamKey());
        console.log('autoDispatch ejecutándose | teamKey:', _cMyTeamKey(),
            '| total players:', (window.players||[]).length,
            '| homePlayers (mi equipo):', homePlayers.length || '(NINGUNO)');  // v857: sin nombres (test_consola_sin_pii)

        // 1. Obtener links y contactos
        const linksSnap = await getDocs(query(collection(db, 'cronos_player_links'), where('clubId', '==', me.clubId || '')));
        const links = [];
        linksSnap.forEach(d => links.push({ _id: d.id, ...d.data() }));

        if (typeof loadEmailConfig === 'function') await loadEmailConfig();
        const contacts = (typeof emailConfig !== 'undefined' && emailConfig.contacts) ? emailConfig.contacts : [];

        // --- MEJORA: COMPROBAR PRE-SELECCIÓN DEL PARTIDO ---
        // El filtro por destinatario lo aplica `_cronosResolveParentReportTargets`
        // (v217) con esta misma preselección; aquí sólo se lee.
        const preSelectionIds = JSON.parse(localStorage.getItem('cronos_match_rpt_selection') || 'null');

        // --- FASE A: INFORME GLOBAL (STAFF + ENTRENADOR) ---
        const globalText = `📊 *INFORME GLOBAL DE PARTIDO*\n` +
                          `━━━━━━━━━━━━━━━━\n` +
                          `📅 ${matchDate}\n` +
                          // v707 · El marcador se lee LOCAL - VISITANTE, así que
                          // los nombres van por LADO (no «yo» y «el rival»): con
                          // `TEAM_NAMES.home … rivalName` un 0-3 ganado fuera se
                          // leía como si lo hubiera marcado el rival.
                          `⚽ ${TEAM_NAMES.home} ${scoreHome} - ${scoreAway} ${TEAM_NAMES.away}\n\n` +
                          `Informes individuales generados y enviados a familiares / jugadores autorizados.\n` +
                          `_Cronos Fútbol_`;

        // ── Generar un matchId DETERMINISTA para este partido ────────────────
        // CRÍTICO: si usamos Date.now(), cada ejecución de autoDispatch genera
        // un ID diferente → setDoc crea un doc NUEVO en vez de sobreescribir
        // → los padres ven el informe duplicado N veces.
        // Solución: construir el ID con datos del partido que no cambian
        // (coachUid + fecha + rival + marcador) → idempotente aunque se llame
        // múltiples veces en el mismo partido (o el usuario cambie de rol).
        // v872 · Con partido en directo el id lleva además el del directo: dos
        // partidos del mismo día con el mismo rival y marcador ya no comparten
        // informes (prueba de campo 30-11). Ver js/coach/comms/match-report-id.js.
        const _today = new Date().toISOString().split('T')[0]; // YYYY-MM-DD
        const sharedMatchId = window.cronosIdInformesPartido({
            uid: me.uid, fecha: _today, rival: rivalName, local: scoreHome, visitante: scoreAway,
            liveId: (typeof liveMatchId !== 'undefined' && liveMatchId) ? liveMatchId : null,
        });
        // Guardar globalmente para que el envío manual pueda reutilizarlo.
        window._cronosLastAutoDispatchMatchId = sharedMatchId;

        // ── Resolver destinatarios staff ANTES de escribir reports ──────────
        // FIX: antes los staff reports se escribían sin staffUids, así que los
        // directores/coordinadores no podían leerlos por las reglas de Firestore.
        // Ahora resolvemos el staff primero para incluir sus UIDs en cada doc.
        const notifiedUids = new Set();
        let staffToNotify = [];
        try {
            const _fns2 = { collection, getDocs, query, where };
            staffToNotify = (await _cGetStaff(db, me.clubId || '', _fns2)) || [];
        } catch (e) {
            console.warn('[autoDispatch] _cGetStaff falló, usando emailConfig:', e.message);
        }
        // Fuente complementaria: contactos de tipo staff con uid
        contacts.filter(c => c.type !== 'parent' && c.uid)
            .forEach(c => {
                if (!staffToNotify.some(s => s.uid === c.uid)) {
                    staffToNotify.push({ uid: c.uid, role: c.role || 'staff', email: c.email || '' });
                }
            });
        // ── Pieza 2: filtrar coordinadores por modalidad del partido ──────
        // Director Deportivo siempre; Coordinador solo si su coordinatorType
        // (f7/f11/f711) encaja con la modalidad de la categoría del partido.
        if (typeof window._cronosResolveStaffForMatch === 'function') {
            const _matchCat  = window._currentMatchCategory || '';
            const _matchMode = (typeof currentMode !== 'undefined' ? currentMode : null);
            const _before = staffToNotify.length;
            staffToNotify = window._cronosResolveStaffForMatch(staffToNotify, _matchCat, _matchMode);
            if (staffToNotify.length !== _before) {
                console.log('[autoDispatch] Staff filtrado por modalidad (' +
                    (window._cronosMatchModality(_matchCat, _matchMode) || '?') + '): ' +
                    _before + ' → ' + staffToNotify.length);
            }
        }
        // FIX (P11-D): incluir SIEMPRE me.uid (el propio entrenador) como red de
        // seguridad, para que la query array-contains del Panel de Dirección
        // nunca quede vacía aunque el club no tenga staff asignado todavía.
        const _allStaffUids = Array.from(new Set([...staffToNotify.map(s => s.uid).filter(Boolean), me.uid].filter(Boolean)));

        // FIX (v217): aplicar pre-seleccion per-partido al staff TAMBIEN.
        // Si preSelectionIds esta presente (modal de convocatoria usado),
        // filtramos staffToNotify para QUE SOLO queden los contactos cuyo
        // id este en la pre-seleccion. El director/coordinador se mantiene
        // SIEMPRE (Regla 1) salvo que el entrenador lo haya deschequeado
        // explicitamente en el modal del partido.
        if (preSelectionIds && Array.isArray(preSelectionIds) && preSelectionIds.length > 0) {
            const _staffSel = new Set(preSelectionIds.map(String));
            staffToNotify = staffToNotify.filter(s => {
                // Conservar si su uid O email coincide con un contacto seleccionado.
                if (!s) return false;
                if (s.uid && _staffSel.has(String(s.uid))) return true;
                if (s.email) {
                    const matchByEmail = (contacts || []).some(c =>
                        c && c.type !== 'parent' && c.email &&
                        String(c.email).toLowerCase() === String(s.email).toLowerCase() &&
                        _staffSel.has(String(c.id))
                    );
                    if (matchByEmail) return true;
                }
                return false;
            });
            if (window._cronosDiagReports) {
                console.log('[autoDispatch] Staff filtrado por pre-seleccion per-partido:',
                    staffToNotify.length, 'destinatarios');
            }
        }

        // FIX v177: Log SIEMPRE (no condicional) para diagnosticar por qué
        // el informe colectivo no llega al director/coordinador.

        // ══════════════════════════════════════════════════════════════════
        //  📴 v869 · LOS INFORMES SE PREPARAN DE GOLPE Y SE ENCOLAN SIN ESPERAR
        // ══════════════════════════════════════════════════════════════════
        //  Producción, CD Arinaga (28-11): CUATRO partidos seguidos (30-10,
        //  13-11, 20-11, 27-11) con UN solo informe de staff y CERO copias del
        //  entrenador. Aquí había un `await setDoc` POR JUGADOR: sin cobertura
        //  al pitar el final, el primero no recibe acuse y la cadena se queda
        //  parada en él; al bloquear el iPad, iOS mata la página y el resto —la
        //  FASE C, «Mis Informes», la última— no llega a existir. El SDK subía
        //  días después la única escritura que sí se había pedido (createdAt
        //  27-11 22:35 → llegada 28-11 01:07; la del 30-10, el 12-11).
        //
        //  🔑 Ahora: (1) se construyen TODOS los documentos de staff y del
        //  entrenador antes de escribir nada; (2) se guardan en el dispositivo
        //  (`cronos_informes_pendientes_<matchId>`, aislada por uid como todo
        //  localStorage); (3) se piden en DOS lotes —entrenador primero— sin
        //  esperar al servidor más de unos segundos; (4) el respaldo se borra
        //  sólo con el acuse, y si no llega lo reintenta
        //  `_cronosReintentaInformesPendientes` al volver la red o al reabrir.
        //  Mismos ids deterministas de siempre: repetir no duplica.
        //  Los campos de cada documento NO cambian: son los mismos literales.
        const _staffDocs = [];
        const _coachDocs = [];
        // ── Documentos cronos_player_reports para el Gantt del staff ──
        // Un documento por jugador con type='staff_match_report' y staffReport=true.
        // FIX: incluye staffUids para que las reglas de Firestore permitan leer
        // a directores y coordinadores (request.auth.uid in resource.data.staffUids).
        for (const p of homePlayers) {
            const srId = `${sharedMatchId}_staff_p${p.number}`;
            _staffDocs.push({ id: srId, data: {
                matchId:       sharedMatchId,
                type:          'staff_match_report',
                staffReport:   true,          // ← filtro exclusivo del panel staff
                staffUids:     _allStaffUids, // ← FIX: UIDs de staff para reglas Firestore
                // 💬 v690 · Comentarios del partido (sólo cuerpo técnico).
                matchComments: (typeof window.cronosComentariosDelPartido === 'function')
                                 ? window.cronosComentariosDelPartido() : [],
                // 🔵🔴 v693 · Pérdidas/Recuperaciones (mismo criterio: cuerpo técnico).
                matchPR:       (typeof window.cronosPRDelPartido === 'function')
                                 ? window.cronosPRDelPartido() : null,
                // 📈 v774 · Estadísticas avanzadas (mismo criterio: cuerpo técnico).
                matchStats:    (typeof window.cronosSAvDelPartido === 'function')
                                 ? window.cronosSAvDelPartido() : null,
                clubId:        me.clubId || null,
                coachUid:      me.uid,
                coachEmail:    me.email,
                coachName:     (typeof window._ccNombreDe === 'function' ? window._ccNombreDe(me) : '') || '',   // v755
                matchDate:     new Date().toISOString().split('T')[0],
                rival:         rivalName,
                scoreHome,
                scoreAway,
                myTeamRole:    _cMyTeamKey(),   // 'home' | 'away' — perspectiva del entrenador (resultado V/D/E correcto)
                // 🏆 v735 · EL TIPO DE PARTIDO SE SELLA AQUÍ, y por eso hay que
                // sellarlo: sin él, el informe no puede decir después si aquel
                // encuentro contaba para la estadística oficial de la temporada
                // o era un amistoso. '' cuando no consta — no se inventa.
                matchType:     (typeof window.cronosTipoPartidoActual === 'function')
                                 ? window.cronosTipoPartidoActual() : '',
                category:      window._currentMatchCategory || '',
                subcategory:   _cMatchSubcatFor(me, window._currentMatchCategory || ''),
                // El informe pertenece al EQUIPO. Se sella su clave para que la
                // consulta por equipo sea directa y no dependa de recalcularla
                // desde los textos de categoría (que un día pueden renombrarse).
                teamId:        (typeof window.cronosTeamId === 'function')
                                 ? window.cronosTeamId(me.clubId || '', window._currentMatchCategory || '',
                                                       _cMatchSubcatFor(me, window._currentMatchCategory || ''))
                                 : '',
                createdAt:     new Date().toISOString(),
                ...(typeof window.cronosGuestFields === 'function' ? window.cronosGuestFields(p) : {}),
                ...(typeof window.cronosCodigoFields === 'function' ? window.cronosCodigoFields(p) : {}),   // v767 · código
                playerNumber:  String(p.number || ''),
                playerAlias:   p.alias || p.name || '',
                position:      p.position || p.pos || '',
                goals:         p.goals  || 0,
                cards:         p.cards  || null,
                injured:       p.injured || false,
                minutesPlayed: typeof formatTime === 'function' ? formatTime(p.time || 0) : String(p.time || 0),
                // PT (2026-08-13): la titularidad se elegia en la convocatoria y NO
                // se guardaba en ningun sitio, asi que el acumulado no podia
                // contarla. cronosFueTitular (js/core/utils.js) es la UNICA
                // definicion; los tres escritores de informes usan esta misma.
                wasStarter:    typeof window.cronosFueTitular === 'function' ? window.cronosFueTitular(p) : false,
                history:       _parseHistoryForFirestore(p.history || []),
            } });
        }

        // ── FASE C (documentos): copia del informe para el propio entrenador ──
        // v869 · Se CONSTRUYE aquí, junto a la del staff, y se encola PRIMERO:
        // era la última escritura del despacho y la primera en perderse.
        // Usa el mismo matchId que el informe del staff para agrupación coherente.
        for (const p of homePlayers) {
            const rptId = `${sharedMatchId}_coach_p${p.number}`;
            _coachDocs.push({ id: rptId, data: {
                matchId:       sharedMatchId,
                type:          'collective_match_report',
                staffReport:   false,         // no aparece en vista del staff (ya tiene staffReport=true)
                _forCoach:     true,
                // 💬 v690 · Comentarios del partido (sólo cuerpo técnico).
                matchComments: (typeof window.cronosComentariosDelPartido === 'function')
                                 ? window.cronosComentariosDelPartido() : [],
                // 🔵🔴 v693 · Pérdidas/Recuperaciones (mismo criterio).
                matchPR:       (typeof window.cronosPRDelPartido === 'function')
                                 ? window.cronosPRDelPartido() : null,
                // 📈 v774 · Estadísticas avanzadas (mismo criterio).
                matchStats:    (typeof window.cronosSAvDelPartido === 'function')
                                 ? window.cronosSAvDelPartido() : null,
                clubId:        me.clubId || null,
                coachUid:      me.uid,
                coachEmail:    me.email,
                coachName:     (typeof window._ccNombreDe === 'function' ? window._ccNombreDe(me) : '') || '',   // v755
                matchDate:     new Date().toISOString().split('T')[0],
                rival:         rivalName,
                scoreHome,
                scoreAway,
                myTeamRole:    _cMyTeamKey(),   // 'home' | 'away' — perspectiva del entrenador (resultado V/D/E correcto)
                // 🏆 v735 · El tipo viaja en TODAS las copias del informe:
                // si faltara en una, esa pantalla sería la única que no
                // sabría si el partido cuenta para la temporada.
                matchType:     (typeof window.cronosTipoPartidoActual === 'function')
                                 ? window.cronosTipoPartidoActual() : '',
                category:      window._currentMatchCategory || '',
                subcategory:   _cMatchSubcatFor(me, window._currentMatchCategory || ''),
                // Clave de equipo: el informe es del equipo, no del autor.
                teamId:        (typeof window.cronosTeamId === 'function')
                                 ? window.cronosTeamId(me.clubId || '', window._currentMatchCategory || '',
                                                       _cMatchSubcatFor(me, window._currentMatchCategory || ''))
                                 : '',
                createdAt:     new Date().toISOString(),
                ...(typeof window.cronosGuestFields === 'function' ? window.cronosGuestFields(p) : {}),
                ...(typeof window.cronosCodigoFields === 'function' ? window.cronosCodigoFields(p) : {}),   // v767 · código
                playerNumber:  String(p.number||''),
                playerAlias:   p.alias || p.name || '',
                position:      p.position || p.pos || '',
                goals:         p.goals  || 0,
                cards:         p.cards  || null,
                injured:       p.injured || false,
                minutesPlayed: typeof formatTime==='function' ? formatTime(p.time||0) : String(p.time||0),
                wasStarter:    typeof window.cronosFueTitular === 'function' ? window.cronosFueTitular(p) : false,
                history:       _parseHistoryForFirestore(p.history||[]),
            } });
        }

        // ── FASE B (documentos): INFORMES INDIVIDUALES A LAS FAMILIAS — v171 ──
        // REGLA 3 (estricta): se itera por PADRES (no por jugadores). Cada padre
        // con el checkbox INF (tag 'rpt') y un inviteCode válido (J<dorsal>)
        // recibe EXACTAMENTE 1 informe del jugador cuyo número coincide con su
        // dorsal, y solo si ese jugador fue convocado (homePlayers). El
        // emparejado es SOLO por dorsal, nunca por nombre. La resolución vive en
        // el helper compartido, idéntico al del despacho manual.
        // FIX (v217): pasar preSelectionIds como 4o argumento para que el helper
        // respete ESTRICTAMENTE el checkbox per-partido (modal de convocatoria).
        // Si preSelectionIds es null (no se uso el modal), el helper cae al
        // comportamiento legacy (tag 'rpt' global).
        // v507 · La RESOLUCIÓN de destinatarios estaba fuera de todo try: si
        // lanzaba (contactos o links mal formados), se llevaba por delante la
        // FASE C. Cada padre se prepara por separado.
        // 📴 v869 · Se PREPARA aquí y se pide con los demás informes, antes de
        // cualquier aviso: sin red, el `await setDoc` del primer padre dejaba
        // sin informe a todos los demás (mismo fallo que el del entrenador).
        let _parentTargets = [];
        // ⛔⛔ SIN ROL DE FAMILIAS, ESTA FASE NO EXISTE.
        //  Es la más importante de cortar de las tres: no la pulsa nadie —
        //  corre sola al terminar el partido—, así que esconder el botón del
        //  post-partido no la habría detenido y el club habría seguido
        //  mandando informes individuales a unas familias que su propia
        //  configuración dice que no existen.
        const _hayFamilias = (typeof window.cronosHayPadres !== 'function') || window.cronosHayPadres();
        if (!_hayFamilias) {
            console.info('[autoDispatch] Rol de familias desactivado: se omite la fase de padres.');
        }
        // 🔒 v764 · el EQUIPO del partido: sólo sus familias reciben (panel.js).
        const _eqPartido = (typeof window.cronosEquipoAbierto === 'function') ? window.cronosEquipoAbierto() : '';
        try {
            _parentTargets = _hayFamilias
                ? (_cronosResolveParentReportTargets(contacts, links, homePlayers, preSelectionIds, _eqPartido) || [])
                : [];
            if (typeof window._cronosAvisaFamiliasSinEquipo === 'function') window._cronosAvisaFamiliasSinEquipo(_parentTargets);
        } catch (targetsErr) {
            console.error('[autoDispatch] No se pudieron resolver los padres destinatarios ' +
                '(se continúa con la copia del entrenador):', targetsErr && targetsErr.message, targetsErr);
        }
        const _familiaDocs = [];
        const _familiaPrep = [];
        for (const { parentUid, dorsal, player } of _parentTargets) {
            // FIX v176: cada padre en su propio try/catch: un dato roto de uno
            // no deja sin informe a los demás.
            try {
            // Texto individual de este jugador
            const cardLbl = player.cards === 'amarilla' ? '🟨 TARJETA' : player.cards === 'roja' ? '🟥 TARJETA' : 'Sin tarjetas';
            const stats = `⏱️ ${formatTime(player.time || 0)} min | ⚽ GOL ×${player.goals || 0} | ${cardLbl}`;
            const indivText = `📊 *INFORME INDIVIDUAL: ${player.name}*\n` +
                             `━━━━━━━━━━━━━━━━\n` +
                             `📅 ${matchDate}\n` +
                             `⚽ Partido vs ${rivalName}\n` +
                             `📈 Rendimiento: ${stats}\n\n` +
                             `Revisa el panel de informes para más detalles.\n` +
                             `_Cronos Fútbol_`;

            // ── Documento cronos_player_reports para el panel del padre ──
            // ID determinista e idempotente: {matchId}_parent_{parentUid}_p{dorsal}
            const prId = `${sharedMatchId}_parent_${parentUid}_p${dorsal}`;
            _familiaDocs.push({ id: prId, data: {
                matchId:       sharedMatchId,
                type:          'parent_player_report',
                parentUid:     parentUid,
                clubId:        me.clubId || null,
                coachUid:      me.uid,
                coachEmail:    me.email,
                coachName:     (typeof window._ccNombreDe === 'function' ? window._ccNombreDe(me) : '') || '',   // v755
                matchDate:     new Date().toISOString().split('T')[0],
                rival:         rivalName,
                scoreHome,
                scoreAway,
                myTeamRole:    _cMyTeamKey(),   // 'home' | 'away' — perspectiva del entrenador (resultado V/D/E correcto)
                // 🏆 v735 · También en la copia del Área de Familias: el informe
                // del jugador lo enseña igual que el del cuerpo técnico.
                matchType:     (typeof window.cronosTipoPartidoActual === 'function')
                                 ? window.cronosTipoPartidoActual() : '',
                createdAt:     new Date().toISOString(),
                playerNumber:  String(dorsal),
                playerAlias:   player.alias || player.name || '',
                ...(typeof window.cronosCodigoFields === 'function' ? window.cronosCodigoFields(player) : {}),   // v767 · código
                goals:         player.goals  || 0,
                cards:         player.cards  || 'ninguna',
                injured:       player.injured || false,
                // 🔵🔴 v705 · Pérdidas y recuperaciones DE ESTE JUGADOR.
                // ⚠️ NO viaja `matchPR`, que lleva el desglose de TODO el
                // equipo: a la familia sólo le corresponde lo de su hijo, y
                // esa es la misma política que ya rige el resto de su panel
                // (la vista "pobre" de v619, justificada por RGPD).
                prPropio:      (typeof window.cronosPRDelPartido === 'function' &&
                                typeof window.cronosPRDeJugador === 'function')
                                 ? window.cronosPRDeJugador(window.cronosPRDelPartido(), dorsal)
                                 : null,
                minutesPlayed: typeof formatTime === 'function' ? formatTime(player.time || 0) : String(player.time || 0),
                wasStarter:    typeof window.cronosFueTitular === 'function' ? window.cronosFueTitular(player) : false,
                history:       _parseHistoryForFirestore(player.history || []),
            } });
            _familiaPrep.push({ parentUid, dorsal, player, prId, indivText });
            } catch (prepErr) {
                console.warn('[autoDispatch] Error preparando el informe de un padre:', {
                    parentUid, dorsal,
                    code: prepErr && prepErr.code,
                    message: prepErr && prepErr.message,
                }, prepErr);
            }
        }

        // ── Encolar: entrenador primero, luego staff, luego familias. ──
        // Las familias van SUELTAS (un envío por familia): un lote es atómico y
        // un rechazo de las reglas con UN padre dejaría sin informe a todos (v176).
        const _estadoInformes = await _cronosEncolaInformesCriticos(db, sharedMatchId, me.uid,
            [{ nombre: 'entrenador', docs: _coachDocs }, { nombre: 'staff', docs: _staffDocs },
             { nombre: 'familias', docs: _familiaDocs, suelto: true }],
            { writeBatch, doc });
        if (_estadoInformes === null) {
            // Sin acuse todavía (sin red o servidor lento): el entrenador lo
            // tiene que saber ANTES de bloquear el iPad. Lo que sigue (avisos
            // al staff y a las familias) puede quedarse esperando a la red.
            showToast('📴 Informes guardados en este dispositivo: se subirán automáticamente al recuperar la conexión. ' +
                      'No borres los datos de la app.', 8000);
        } else if (_estadoInformes === false) {
            showToast('⚠️ El servidor ha rechazado algún informe de este partido (permisos). ' +
                      'Avisa al administrador del club.', 8000);
        }
        console.log(`[StaffReport] TOTAL informes staff escritos en cronos_player_reports: ${_staffDocs.length} (+ ${_coachDocs.length} del entrenador; pedidos en lote) (matchId=${sharedMatchId}, staffToNotify=${staffToNotify.length}, staffUids=${_allStaffUids.length}, confirmado=${_estadoInformes})`);

        // ── Notificar al staff (coordinador + director) ──────────────────
        // Los destinatarios ya fueron resueltos arriba (antes de los reports).
        // Aquí enviamos las notificaciones Y creamos los hilos de mensajes.
        //
        // ⚠️ v507 · ESTE BLOQUE NO PUEDE TUMBAR LA FUNCIÓN. El `setDoc` de la
        // notificación de abajo estaba SIN try: un permission-denied con un
        // solo miembro del staff saltaba al catch general y se llevaba por
        // delante la FASE B y, sobre todo, la FASE C —la copia del propio
        // entrenador—, que es la última en escribirse. Ése es exactamente el
        // cuadro reportado: "el informe llega al Director y al Coordinador
        // pero no al entrenador". Los informes de staff (FASE A) ya estaban
        // escritos ANTES, así que el fallo era invisible por ese lado.
        try {
        for (const staff of staffToNotify) {
            if (!staff.uid || notifiedUids.has(staff.uid)) continue;
            notifiedUids.add(staff.uid);

            // FIX (v178): Log detallado por cada staff para diagnosticar

            // ── 1. Notificación push/UI ───────────────────────────────
            const notifId = `notif_global_rpt_${staff.uid}_${Date.now().toString(36)}`;
            await setDoc(doc(db, 'cronos_notifications', notifId), {
                type: 'aviso_partido_finalizado',
                clubId: me.clubId || null,
                userId: staff.uid,           // ← FIX: campo que las reglas verifican
                coachUid: me.uid,            // ← FIX (C2): coachUid para reglas Firestore
                parentUid: staff.uid,
                staffUid: staff.uid,
                matchDate, rival: rivalName, scoreHome, scoreAway,
                message: globalText.replace(/[*_]/g, ''),
                createdAt: new Date().toISOString()
            });

            // ── 2. Hilo de mensajes para el staff ──────────────────────
            // FIX v176: El auto-despacho NO creaba hilos de mensajes para el
            // staff, así que el director/coordinador solo recibía la notificación
            // push pero NO veía el informe en su bandeja de mensajes.
            // Ahora se crea el hilo con el mismo patrón que el despacho manual.
            const threadId = _cStaffThreadId(me.clubId, me.uid, staff.uid);
            const staffMsgEntry = { sender: 'coach', text: globalText, timestamp: new Date().toISOString(), type: 'collective_report' };
            try {
                // Intentar actualizar el hilo existente (añadir mensaje)
                // FIX (v180): Incluir campos de identidad para que las queries del
                // director/coordinador (por clubId, staffUid, parentUid, participants)
                // encuentren este hilo. Sin estos campos, updateDoc solo añade el
                // mensaje pero el hilo sigue siendo invisible para director/coordinador.
                await updateDoc(doc(db, 'cronos_messages', threadId), {
                    messages: arrayUnion(staffMsgEntry),
                    lastMessage: '📊 Informe colectivo de partido',
                    lastMessageAt: staffMsgEntry.timestamp,
                    unreadByStaff: (typeof firebase !== 'undefined' && firebase.firestore) ? firebase.firestore.FieldValue.increment(1) : 1,
                    // FIX (v180): campos de identidad para consultas del director/coordinador
                    staffUid:      staff.uid,
                    parentUid:     staff.uid,
                    participants:  arrayUnion(me.uid, staff.uid),
                    clubId:        me.clubId || null,
                    recipientType: 'staff'
                });
            } catch(updateErr) {
                // Si falla update (hilo no existe), crear con setDoc
                try {
                    await setDoc(doc(db, 'cronos_messages', threadId), {
                        threadId,
                        coachUid:      me.uid,
                        coachEmail:    me.email,
                        clubId:        me.clubId || null,
                        participants:  [me.uid, staff.uid],
                        staffUids:     [staff.uid],
                        staffUid:      staff.uid,
                        parentUid:     staff.uid,     // FIX (v178): club-reports.js busca por parentUid
                        recipientType: 'staff',
                        messages:      [staffMsgEntry],
                        lastMessage:   '📊 Informe colectivo de partido',
                        lastMessageAt: staffMsgEntry.timestamp,
                        unreadByCoach: 0,
                        unreadByStaff: 1
                    });
                } catch(thErr) {
                    if(window._CRONOS_DEBUG) console.warn('[autoDispatch] Error creando hilo staff:', {
                        code: thErr && thErr.code,
                        message: thErr && thErr.message,
                        threadId,
                        staffUid: staff.uid,
                        coachClubId: me.clubId || null,
                    }, thErr);
                }
            }
        }
        } catch (staffLoopErr) {
            // v507 · Un fallo notificando al staff NO puede impedir que el
            // entrenador reciba su copia (FASE C). Se registra y se sigue.
            console.error('[autoDispatch] Fallo notificando al staff (se continúa ' +
                'para no perder la copia del entrenador):', staffLoopErr && staffLoopErr.message, staffLoopErr);
        }

        // --- FASE B: AVISOS A LAS FAMILIAS (hilo + notificación) ---
        // 📴 v869 · El INFORME de cada familia (cronos_player_reports, el que
        // ve en su panel) ya se preparó y se pidió arriba, con los del
        // entrenador y el staff. Aquí sólo quedan el mensaje y el aviso, que
        // pueden esperar a la red sin arrastrar a nadie.
        // FIX v176: cada padre en su propio try/catch (un fallo no tumba al resto).
        for (const { parentUid, dorsal, player, prId, indivText } of _familiaPrep) {
            try {
            // ── Enviar mensaje al hilo de chat ───────────────────────────
            // FIX v176: Mismo patrón updateDoc→setDoc que para staff.
            // El hilo de padres usa {coachUid}_{parentUid} como threadId.
            const threadId = `${me.uid}_${parentUid}`;
            const msgEntry = { sender: 'coach', text: indivText, timestamp: new Date().toISOString(), type: 'report' };
            try {
                // FIX (v180): Incluir campos de identidad para consultas
                await updateDoc(doc(db, 'cronos_messages', threadId), {
                    messages: arrayUnion(msgEntry),
                    lastMessage: '📊 Informe de partido enviado',
                    lastMessageAt: msgEntry.timestamp,
                    unreadByParent: (typeof firebase !== 'undefined' && firebase.firestore) ? firebase.firestore.FieldValue.increment(1) : 1,
                    // FIX (v180): campos de identidad
                    parentUid:    parentUid,
                    participants: arrayUnion(me.uid, parentUid),
                    clubId:       me.clubId || null,
                    recipientType: 'parent'
                });
            } catch(e) {
                await setDoc(doc(db, 'cronos_messages', threadId), {
                    threadId, coachUid: me.uid, coachEmail: me.email,
                    clubId: me.clubId || null,                        // ← FIX: para reglas Firestore
                    participants: [me.uid, parentUid],                // ← FIX: para reglas Firestore
                    parentUid: parentUid, messages: [msgEntry], lastMessage: '📊 Informe de partido enviado',
                    lastMessageAt: msgEntry.timestamp, unreadByCoach: 0, unreadByParent: 1
                });
            }

            // ── Notificación push para el padre ───────────────────────────
            const notifId = `notif_indiv_rpt_${parentUid}_${Date.now().toString(36)}`;
            await setDoc(doc(db, 'cronos_notifications', notifId), {
                type:         'informe_partido',
                clubId:       me.clubId || null,
                userId:       parentUid,                           // ← FIX: campo que las reglas verifican
                coachUid:     me.uid,                              // ← FIX (C2): coachUid para reglas Firestore
                parentUid:    parentUid,
                playerNumber: dorsal,
                playerAlias:  player.alias || player.name,
                rival:        rivalName,
                scoreHome,
                scoreAway,
                minutes:      typeof formatTime==='function' ? formatTime(player.time||0) : String(player.time||0),
                goals:        player.goals || 0,
                cards:        player.cards || 'ninguna',
                history:      _parseHistoryForFirestore(player.history || []),
                matchId:      prId,
                createdAt:    new Date().toISOString()
            });
            } catch(parentErr) {
                // Un padre falló → log y continuar con el siguiente
                console.warn('[autoDispatch] Error enviando informe a padre:', {
                    parentUid, dorsal,
                    code: parentErr && parentErr.code,
                    message: parentErr && parentErr.message,
                }, parentErr);
            }
        }

        localStorage.removeItem('cronos_match_rpt_selection');

        // ── FASE C: INFORME COLECTIVO AL PROPIO ENTRENADOR ───────────────
        // El entrenador siempre recibe su propio informe colectivo como registro.
        // Usa el mismo matchId que el informe del staff para agrupación coherente.
        try {
            const matchId = sharedMatchId; // mismo ID que staff

            // [DIAG TEMP] Confirmar que la FASE C se ejecuta y con qué datos.


            // 📴 v869 · La copia del informe (cronos_player_reports con
            // _forCoach) YA NO SE ESCRIBE AQUÍ: se construye y se encola al
            // principio del despacho, antes que nada, junto a la del staff
            // (`_cronosEncolaInformesCriticos`). Aquí quedan el índice y el aviso.

            // 🪶 v639 · ÍNDICE LIGERO DEL PARTIDO — UNA vez por partido, no una
            //    por jugador. Ver js/match/live/finished-index.js. Va DESPUÉS
            //    de los informes y no bloquea: si falla, el despacho ya está
            //    hecho y el lector cae solo al camino anterior.
            if (typeof window._cronosIndexarPartidoTerminado === 'function') {
                const _catIdx = window._currentMatchCategory || '';
                window._cronosIndexarPartidoTerminado({
                    matchId,
                    clubId:      me.clubId || null,
                    createdBy:   me.uid,
                    coachUid:    me.uid,
                    coachEmail:  me.email,
                    // ⚠️ v707 · ESTOS DOS SON LADOS DEL ENCUENTRO, NO «yo» y «el
                    // rival»: la lista de Partidos Terminados pinta
                    // «homeName vs awayName». Antes `awayName` recibía
                    // `rivalName`, que coincide con el visitante SÓLO jugando en
                    // casa; fuera, el índice quedaba con mi nombre en los dos
                    // lados o con el del rival en el sitio equivocado.
                    homeName:    (typeof TEAM_NAMES !== 'undefined' && TEAM_NAMES.home) || 'LOCAL',
                    awayName:    (typeof TEAM_NAMES !== 'undefined' && TEAM_NAMES.away) || 'VISITANTE',
                    scoreHome, scoreAway,
                    category:    _catIdx,
                    subcategory: _cMatchSubcatFor(me, _catIdx),
                    mode:        (typeof currentMode !== 'undefined' ? currentMode : 'f7'),
                    matchDate:   new Date().toISOString().split('T')[0],
                    createdAt:   new Date().toISOString(),
                    // Mejor esfuerzo: ver la nota en collective-report.js.
                    eventsCount: Array.isArray(window.matchEvents) ? window.matchEvents.length : 0,
                    source:      'cronos_player_reports',
                    docId:       matchId,
                });
            }

            // Notificación in-app para el propio entrenador (formato estándar)
            const coachNotifId = `coach_self_rpt_${me.uid}_${Date.now().toString(36)}`;
            await setDoc(doc(db, 'cronos_notifications', coachNotifId), {
                type:      'informe_colectivo', // Usamos el tipo estándar para que aparezca en el feed
                clubId:    me.clubId || null,
                userId:    me.uid,              // FIX v177: campo que las reglas Firestore verifican (request.auth.uid == resource.data.userId)
                coachUid:  me.uid,
                parentUid: me.uid, // necesario para que el filtro de lectura lo encuentre
                staffUid:  me.uid,
                coachEmail: me.email,
                matchDate: new Date().toISOString().split('T')[0],
                rival: rivalName, 
                scoreHome, 
                scoreAway,
                matchId,
                message:   'Has generado un nuevo informe colectivo de partido.',
                createdAt: new Date().toISOString(),
            });
            // [DIAG TEMP] FASE C completada sin lanzar excepción al nivel superior.
        } catch(e) {
            // [DIAG TEMP] mostrar mensaje + objeto de error completo.
            console.error('FASE C ERROR setDoc coach:', e.message, e);
        }

        showToast('✅ Informes enviados automáticamente (Interno)', 4000);

    } catch(e) {
        console.error('[AutoDispatch] Error:', e);
    }
}

async function saveAllMatchReportsInternal() {
    const me = window._cronosCurrentUser;
    if (!me || !window.players) return;

    // ── GUARD DE IDEMPOTENCIA PERSISTENTE (localStorage) ─────────────────
    // Refuerza el guard en memoria (E4) para que sobreviva a recargas de
    // pagina y recuperaciones de partido. Se limpia al iniciar partido nuevo
    // (ver startMatchWithConvocation -> limpieza de 'cronos_reports_sent_').
    const _scoreHomeNow = document.getElementById('score-home')?.textContent || '0';
    const _scoreAwayNow = document.getElementById('score-away')?.textContent || '0';

    // 🔑🔑🔑 `window.liveMatchId` ERA SIEMPRE `undefined`, y ese es el defecto
    // que dejaba partidos sin consolidar (reportado el 2026-08-14: un 2-0 en
    // Partidos Terminados que no llegó al acumulado del Director).
    //
    // `liveMatchId` se declara `let liveMatchId = null` en js/core/app-init.js:123,
    // y una declaración LÉXICA de nivel superior NO crea propiedad de window.
    // Así que este `||` cogía SIEMPRE la rama de respaldo y la clave del guard
    // no era la del partido, sino
    //     local_{uid}_{fecha UTC}_{nombre local}-{goles}-{goles}
    // Dos pruebas rápidas el mismo día, con los mismos nombres y el mismo
    // resultado, compartían clave: la segunda salía por el `return` de abajo
    // SIN ESCRIBIR NADA Y SIN UN SOLO AVISO. El partido quedaba en el
    // historial y sus datos no llegaban a ningún acumulado.
    //
    // ⚠️ El resto del fichero ya lo leía bien —con `typeof liveMatchId`, ver
    // la huella en memoria de más abajo—: era esta línea la que se desviaba.
    // ⚠️ Se conserva el respaldo por fecha+marcador para el caso sin sync en
    // vivo: su razón de ser es sobrevivir a una recarga, y ahí sigue valiendo.
    const _liveId = (typeof liveMatchId !== 'undefined' && liveMatchId) ? liveMatchId : '';
    const _matchId = _liveId || ('local_' + (window._cronosCurrentUser?.uid || 'u') + '_' + new Date().toISOString().split('T')[0] + '_' + (window.TEAM_NAMES?.home || '') + '-' + _scoreHomeNow + '-' + _scoreAwayNow);
    const _guardKey = 'cronos_reports_sent_' + _matchId;
    if (localStorage.getItem(_guardKey)) {
        console.warn('[AutoReport] Informes ya despachados para ' + _matchId + '; no se repite.');
        return;
    }
    localStorage.setItem(_guardKey, Date.now().toString());

    // ── E4: GUARD DE IDEMPOTENCIA ────────────────────────────────────────
    // El fin de partido se dispara desde varias rutas (endMatch manual,
    // terminateMatch por expulsiones, fin automático del crono). Cada una
    // llamaba a esta función, y cada llamada generaba informes a padres, por
    // lo que el padre recibía el informe individual 2-3 veces (E4: "informe
    // individual triplicado a padres").
    //
    // Solución: despachar como MÁXIMO una vez por partido finalizado.
    // La huella usa liveMatchId si existe; si no (modo sin sync en vivo),
    // se compone con uid + fecha + marcador para distinguir partidos reales
    // del mismo entrenador y evitar bloquear un partido legítimamente nuevo.
    // (_scoreHomeNow / _scoreAwayNow ya estan declarados arriba en el guard persistente)
    const _matchFingerprint =
        (typeof liveMatchId !== 'undefined' && liveMatchId)
            ? `live:${liveMatchId}`
            : `local:${me.uid}:${new Date().toISOString().split('T')[0]}:` +
              `${TEAM_NAMES.home}-${_scoreHomeNow}-${_scoreAwayNow}-${TEAM_NAMES.away}`;

    if (window._cronosLastDispatchedMatch === _matchFingerprint) {
        return;
    }
    // Reservar la huella ANTES del await para cerrar la ventana de carrera
    // entre disparos casi simultáneos (p. ej. crono + botón manual).
    window._cronosLastDispatchedMatch = _matchFingerprint;

    try {
        // Orquestador único: toda la generación de documentos (staff, padres y
        // copia del entrenador) vive en autoDispatchMatchReports(). Antes esta
        // función escribía además un doc `rpt_*` por jugador con parentUid, que
        // el panel del padre mostraba junto al `parent_player_report` generado
        // por autoDispatch → informe duplicado. Eliminado para una sola copia.
        await autoDispatchMatchReports();

    } catch(e) {
        console.error('[AutoReport] Error:', e.message);
        // Si falló, liberar la huella para permitir reintento manual.
        if (window._cronosLastDispatchedMatch === _matchFingerprint) {
            window._cronosLastDispatchedMatch = null;
        }
        // ⚠️ Y LA CLAVE PERSISTENTE TAMBIÉN. Antes sólo se soltaba la huella
        // EN MEMORIA: la de localStorage se quedaba puesta, así que un fallo
        // aislado —permisos, un corte de red— bloqueaba ese partido PARA
        // SIEMPRE, incluso tras recargar. El "reintento manual" que este
        // comentario prometía era inalcanzable, porque la primera línea de
        // esta función volvía a salir por el `return` del guard.
        try { localStorage.removeItem(_guardKey); } catch (_) {}
    }
}

// ════════════════════════════════════════════════════════════════════
//  📴 v869 · INFORMES CRÍTICOS: ENCOLAR SIN ESPERAR Y REINTENTAR
// ════════════════════════════════════════════════════════════════════
//  «Críticos» = la copia del entrenador («Mis Informes») y la del staff
//  (Dirección/Coordinación, Gantt, acumulado). Ver el porqué en
//  autoDispatchMatchReports (caso real del 27-11, CD Arinaga).
//
//  · El RESPALDO vive en localStorage `cronos_informes_pendientes_<matchId>`.
//    La envoltura de js/core/local-uid.js le pega el uid: otra cuenta del
//    mismo iPad no lo ve ni lo sube. Se borra SÓLO con el acuse del servidor.
//  · Los LOTES (`writeBatch`, ≤400 por lote) se piden sin esperar el acuse
//    más de unos segundos: sin red, el SDK los encola (y con la caché
//    persistente los guarda en IndexedDB); el respaldo cubre la caché de
//    memoria y la página que muere antes de pedirlos.
//  · Un lote es atómico. Por eso van DOS (entrenador y staff): si uno lo
//    rechazara, el otro llega igual.
//  · Reintentar es inocuo: ids deterministas y `merge` (no pisa campos que
//    otros hayan añadido después, p. ej. `hiddenByCoordinators`).
//  · Devuelve true (confirmado), null (pendiente: sin red, sin acuse aún o
//    fallo transitorio; el respaldo se queda para el reintento) o false
//    (el servidor RECHAZÓ algo para siempre —permisos—: se registra y sale
//    del respaldo; reintentarlo no lo arreglaría).
//  · Las FAMILIAS van `suelto` (un envío por familia), no en lote: un lote es
//    atómico y un rechazo con un padre dejaría sin informe a todos (v176).
const _CRONOS_INF_PEND = 'cronos_informes_pendientes_';
const _cronosInformesEnVuelo = new Set();   // matchIds con lotes pedidos en ESTA página

function _cronosInformesHayRed() {
    return !(typeof navigator !== 'undefined' && navigator && navigator.onLine === false);
}

async function _cronosEncolaInformesCriticos(db, matchId, uid, grupos, fns, opciones) {
    const reintento = !!(opciones && opciones.reintento);
    const clave = _CRONOS_INF_PEND + matchId;
    const conDocs = (grupos || []).filter(g => g && Array.isArray(g.docs) && g.docs.length);
    if (!conDocs.length) return true;

    // 1 · Respaldo en el dispositivo ANTES de pedir nada.
    if (!reintento) {
        try {
            localStorage.setItem(clave, JSON.stringify({ v: 1, matchId, uid: uid || '', guardadoEn: Date.now(), grupos: conDocs }));
        } catch (e) {
            console.warn('[Informes] No se pudo guardar el respaldo local (se envía igual):', e && e.message);
        }
    }

    // 2 · Pedir los lotes, sin encadenar acuses. Un grupo `suelto` (familias)
    //     va documento a documento: un rechazo con uno no arrastra al resto.
    //     Cada lote que se confirma SALE del respaldo; uno que las reglas
    //     rechazan de forma definitiva también (se registra): reintentarlo
    //     no lo arreglaría y bloquearía el respaldo de los demás.
    const quitaDelRespaldo = (ids) => {
        try {
            const p = JSON.parse(localStorage.getItem(clave) || 'null');
            if (!p || !Array.isArray(p.grupos)) return;
            p.grupos = p.grupos.map(g => ({ ...g, docs: g.docs.filter(d => ids.indexOf(d.id) < 0) }))
                               .filter(g => g.docs.length);
            if (p.grupos.length) localStorage.setItem(clave, JSON.stringify(p));
            else localStorage.removeItem(clave);
        } catch (_) {}
    };
    const DEFINITIVOS = ['permission-denied', 'invalid-argument', 'failed-precondition'];
    const lotes = [];
    for (const g of conDocs) {
        const paso = g.suelto ? 1 : 400;
        for (let i = 0; i < g.docs.length; i += paso) {
            const trozo = g.docs.slice(i, i + paso);
            const ids = trozo.map(d => d.id);
            const tipoGrupo = g.nombre;   // 'entrenador' | 'staff' | 'familias' (no es dato personal)
            let pedido;
            try {
                const b = fns.writeBatch(db);
                trozo.forEach(d => {
                    const ref = fns.doc(db, 'cronos_player_reports', d.id);
                    if (reintento) b.set(ref, d.data, { merge: true });
                    else b.set(ref, d.data);
                });
                pedido = b.commit();
            } catch (e) {
                pedido = Promise.reject(e);
            }
            lotes.push(pedido.then(() => { quitaDelRespaldo(ids); return 'ok'; }, (e) => {
                if (e && DEFINITIVOS.indexOf(e.code) >= 0) {
                    console.error('[Informes] Rechazado por el servidor; no se reintentará:',
                        tipoGrupo, ids.length, 'doc(s)', e.code);
                    quitaDelRespaldo(ids);
                    return 'rechazado';
                }
                throw e;   // transitorio: se queda en el respaldo
            }));
        }
    }
    _cronosInformesEnVuelo.add(matchId);
    // true = todo confirmado · false = algo rechazado para siempre (ya fuera
    // del respaldo) · el rechazo de la promesa = algo transitorio pendiente.
    const todos = Promise.all(lotes).then((rs) => {
        try { localStorage.removeItem(clave); } catch (_) {}
        return rs.every(r => r === 'ok');
    });
    todos.catch(e => {
        console.warn('[Informes] Sin confirmar: quedan guardados en el dispositivo para reintentar.',
            matchId, e && (e.code || e.message));
    }).then(() => { _cronosInformesEnVuelo.delete(matchId); });

    // 3 · Esperar un poco, nunca indefinidamente: el iPad puede bloquearse.
    if (!_cronosInformesHayRed()) return null;
    let temporizador = null;
    const espera = new Promise(r => { temporizador = setTimeout(() => r(null), 6000); });
    const res = await Promise.race([todos.catch(() => null), espera]);
    try { clearTimeout(temporizador); } catch (_) {}
    return res;
}

let _cronosReintentoInformesOcupado = false;
async function _cronosReintentaInformesPendientes() {
    if (_cronosReintentoInformesOcupado) return 'ocupado';
    const me = window._cronosCurrentUser;
    const db = window._cronos_auth && window._cronos_auth.db;
    if (!me || !me.uid || !db) return 'sin-sesion';
    if (!_cronosInformesHayRed()) return 'sin-red';
    let claves = [];
    try {
        claves = (typeof window.cronosClavesLocales === 'function')
            ? window.cronosClavesLocales(_CRONOS_INF_PEND)
            : Object.keys(localStorage).filter(k => k.indexOf(_CRONOS_INF_PEND) === 0);
    } catch (_) { return 'sin-almacen'; }
    if (!claves.length) return 'nada';

    _cronosReintentoInformesOcupado = true;
    try {
        const { doc, writeBatch } = await import(
            'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js');
        let subidos = 0;
        for (const clave of claves) {
            let p = null;
            try { p = JSON.parse(localStorage.getItem(clave) || 'null'); } catch (_) {}
            if (!p || !p.matchId || !Array.isArray(p.grupos)) {
                try { localStorage.removeItem(clave); } catch (_) {}
                continue;
            }
            if (p.uid && p.uid !== me.uid) continue;              // de otra cuenta
            if (_cronosInformesEnVuelo.has(p.matchId)) continue;  // ya pedido en esta página
            if (Date.now() - (p.guardadoEn || 0) > 30 * 864e5) {
                console.error('[Informes] Respaldo de más de 30 días sin subir; se descarta:', p.matchId);
                try { localStorage.removeItem(clave); } catch (_) {}
                continue;
            }
            const r = await _cronosEncolaInformesCriticos(db, p.matchId, p.uid, p.grupos,
                { writeBatch, doc }, { reintento: true });
            if (r === true) subidos++;
        }
        if (subidos && typeof showToast === 'function') {
            showToast('✅ Informes de partido pendientes subidos (' + subidos + ')', 5000);
        }
        return subidos;
    } catch (e) {
        console.warn('[Informes] Reintento fallido; se probará más tarde:', e && e.message);
        return 'error';
    } finally {
        _cronosReintentoInformesOcupado = false;
    }
}
window._cronosReintentaInformesPendientes = _cronosReintentaInformesPendientes;

// Al volver la red y cada minuto (sólo lee localStorage si no hay nada).
(function () {
    if (typeof window.addEventListener === 'function') {
        window.addEventListener('online', () => { setTimeout(_cronosReintentaInformesPendientes, 3000); });
    }
    if (typeof setInterval === 'function') {
        setInterval(() => { _cronosReintentaInformesPendientes(); }, 60000);
    }
})();
