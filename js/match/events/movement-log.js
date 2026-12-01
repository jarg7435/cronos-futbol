// ══════════════════════════════════════════════════════════════════
// CHRONOS FÚTBOL — MATCH/EVENTS/MOVEMENT LOG
// logMovement, logEvent, resetMatch, goBackToSetup, changeScore, export
// Extraído de app.js (líneas 5234-5809)
// ══════════════════════════════════════════════════════════════════

// ════════════════════════════════════════════════════════════════════
//  v445 · LA HORA REAL DEL RELOJ, ANEXADA AL APUNTE
//
//  Petición del autor: el Informe Colectivo tiene que enseñar la hora real de
//  cada incidencia, "como ya aparece en el historial del partido en vivo".
//
//  🔑 Y NO ESTABA GUARDADA EN NINGÚN SITIO QUE EL INFORME PUEDA LEER. El visor
//  la saca de `live_matches.events[].realTime`, que es otra colección y además
//  se borra a las 10 h del final del partido. El historial del jugador —lo que
//  de verdad viaja al informe— sólo llevaba el reloj DEL PARTIDO (MM:SS). Así
//  que hay que capturarla aquí, en el momento del suceso.
//
//  ⚠️ SE ANEXA AL FINAL Y CON '@', y esto es lo delicado:
//  `_parseHistoryForFirestore` saca el minuto con /(\d{1,2}):(\d{2})/, que
//  coge la PRIMERA hora que encuentra en la cadena. Puesta delante, el informe
//  entero leería como minuto de partido las 20:10 del reloj de pared y el
//  cronograma se iría al garete sin dar un solo error. Al final, la primera
//  sigue siendo la del partido.
//
//  ⚠️ Y NO SE PUEDE RECUPERAR HACIA ATRÁS: los partidos ya jugados no la
//  tienen. Sus informes seguirán mostrando sólo el minuto de partido, que es
//  como se han visto hasta ahora.
// ════════════════════════════════════════════════════════════════════
function _horaRealAhora() {
    try {
        return new Date().toLocaleTimeString('es-ES',
            { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    } catch (e) { return ''; }
}
if (typeof window !== 'undefined') window._horaRealAhora = _horaRealAhora;

function logEvent(player, eventType) {
    // Registra gol, tarjeta o lesión con el minuto exacto
    const elapsed = matchPhase === '2nd_half' ? (masterTimeH1 + masterTimeH2) : masterTimeH1;
    const timestamp = formatTime(elapsed);
    const halfLabel = matchPhase === '1st_half' ? '1ªP' : matchPhase === '2nd_half' ? '2ªP' : 'DESC';
    const real = _horaRealAhora();
    player.history.push(`${eventType} a las ${timestamp} (${halfLabel})${real ? ' @' + real : ''}`);
}

function resetMatch() {
    if (!confirm("¿Reiniciar partido? Se perderá el tiempo y las estadísticas, pero se mantendrán los jugadores.")) return;

    // ══════════════════════════════════════════════════════════════════
    //  🔴🔴 v714 · REINICIAR APAGABA EL DIRECTO Y NO LO VOLVÍA A ENCENDER
    // ══════════════════════════════════════════════════════════════════
    //  `stopLiveSync()` pone `liveIsActive = false`, y a partir de ahí
    //  `toggleGame()` no emite NADA —sus dos líneas de envío cuelgan de
    //  `if (liveIsActive)`— ni arranca el vigía del reloj. O sea que el partido
    //  reiniciado se jugaba entero SIN TRANSMITIR: sin documento nuevo, sin
    //  visor, sin avisos a las familias, y con el documento viejo quedándose
    //  con el último latido del partido anterior.
    //
    //  📏 Encaja con lo MEDIDO en producción (inspect_live_matches.js): tres
    //  documentos para una mañana de pruebas y NINGUNO del partido de la
    //  captura 10409.
    //
    //  🔑 UN PARTIDO REINICIADO ES UN PARTIDO NUEVO: cronómetros a cero,
    //  historiales vacíos y cupo de cambios nuevo. Así que le toca un `id`
    //  NUEVO —`liveMatchId = null` es lo que hace que `startLiveSync` lo trate
    //  como nuevo— y no reclamar el del partido anterior, que ya tiene sus
    //  sucesos escritos.
    //
    //  ⚠️ EL ORDEN IMPORTA: el cierre del anterior se deja terminar antes de
    //  soltar el `id`, porque `stopLiveSync` lo usa para su último latido; si
    //  se anula por delante, ese latido se va sin escribir (`if (!liveMatchId)
    //  return`) y el partido viejo se queda sin cerrar.
    const _estabaEnVivo = (typeof liveIsActive !== 'undefined') && liveIsActive;
    const _cierreAnterior = (typeof stopLiveSync === 'function') ? stopLiveSync() : null;
    if (_estabaEnVivo) {
        Promise.resolve(_cierreAnterior).catch(() => {}).then(() => {
            try {
                liveMatchId = null;
                if (typeof startLiveSync === 'function') startLiveSync();
            } catch (e) {
                console.warn('[v714] No se pudo reanudar la transmisión tras reiniciar:', e.message);
            }
        });
    }

    isRunning = false;
    // 🔴 v716 · Puerta única del reloj: un partido reiniciado no puede heredar
    // un intervalo vivo del anterior.
    if (typeof window._cronosParaReloj === 'function') window._cronosParaReloj();
    else clearInterval(timerInterval);
    masterTimeH1 = 0; masterTimeH2 = 0;
    lastTickTime = 0; matchPhase = '1st_half';
    // Y el partido vuelve a estar SIN EMPEZAR, así que el botón tiene que
    // decir EMPEZAR otra vez: sin borrar esta marca, el pintor (que sale del
    // estado) seguiría diciendo REANUDAR. Ver `cronosPintaBotonReloj`.
    window._cronosUltimoToggleLocal = 0;
    // 🟨 Partido nuevo, cupo de cambios nuevo: si no se pusiera a cero, el
    //    Cadete de la segunda jornada arrancaría con los 7 cambios gastados.
    if (window.CronosSubRules && typeof window.CronosSubRules.reset === 'function') {
        window.CronosSubRules.reset();
    }
    // Bloque B: limpiar goles no asignados (propia puerta) del partido anterior
    // para que no se arrastren al marcador del partido reiniciado.
    window._cronosExtraGoals = { home: 0, away: 0 };
    // E4: nuevo partido → liberar el guard de despacho de informes para que
    // los informes del próximo partido vuelvan a enviarse una vez.
    window._cronosLastDispatchedMatch = null;
    // v872 · y el id del despacho anterior: si no, «Enviar informe» en este
    // partido antes de su despacho automático escribía sobre el anterior.
    window._cronosLastAutoDispatchMatchId = null;
    // Punto 2: limpiar la marca de finalización para que el autoguardado del
    // partido reiniciado persista y no sea descartado al recargar la app.
    // v465 · la bandera es por partido: se retira sólo la de ESTA pestaña.
    try {
        const S = window._cronosMatchSlots;
        if (S) {
            const id = S.slotIdActual((typeof liveMatchId !== 'undefined') ? liveMatchId : null);
            if (id) localStorage.removeItem(S.claveFinDe(id));
        }
    } catch (e) {}
    updateMasterUI();
    const btn = document.getElementById('btn-play-pause');
    btn.textContent = 'EMPEZAR'; btn.classList.remove('danger');
    const startersCount = currentMode === 'f7' ? 7 : 11;
    let homeCount = 0, awayCount = 0;
    players.forEach((p) => {
        p.time = 0; p.history = []; p.x = 0; p.y = 0;
        if (p.team === 'home') { homeCount++; p.status = homeCount <= startersCount ? 'field' : 'bench'; }
        else { awayCount++; p.status = awayCount <= startersCount ? 'field' : 'bench'; }
    });
    activeFormationKey = null;
    document.querySelectorAll('.formation-btn').forEach(b => b.classList.remove('active'));
    renderPlayers();
}

function goBackToSetup() {
    // Eliminada la pausa automática para que el modo autónomo sobreviva:
    // if (isRunning) {
    //     isRunning = false; clearInterval(timerInterval);
    //     document.getElementById('btn-play-pause').textContent = 'REANUDAR';
    //     document.getElementById('btn-play-pause').classList.remove('danger');
    // }
    
    // Guardar el estado actual en LocalStorage antes de detener el sync y salir,
    // asegurando que sea recuperable en todo momento
    if (matchPhase !== 'finished' && matchPhase !== 'idle') {
        _saveMatchStateToStorage();
    }
    
    // Finalizar transmisión en vivo al volver al inicio
    stopLiveSync();
    // 🔒 v771 · SALIR DEL PARTIDO SUELTA LA PLAZA (implementar.txt 27-09,
    // IMG_0618). Antes sólo la soltaban «volver a los roles», cerrar sesión y
    // cambiar de equipo: desde aquí el aparato seguía LATIENDO con la
    // convocatoria o la plantilla abiertas, y el otro aparato se topaba con
    // «ya está abierto» o echaba a éste. Desde aquí ya no se escribe el
    // directo (`stopLiveSync` de arriba), así que no hay nada que proteger; al
    // volver, `confirmSetup()` / `openLiveMatchRecovery()` la piden otra vez.
    if (typeof window.cronosSesionLibera === 'function') {
        try { window.cronosSesionLibera(); } catch (e) {}
    }
    // Ocultar card de staff al volver al setup
    const staffCard = document.getElementById('staff-bench-card');
    if (staffCard) { staffCard.style.display = 'none'; staffCard.innerHTML = ''; }
    openSetupModal();
}

// ══════════════════════════════════════════════════════════════════════════
//  v471 · EL BOTÓN + DEL MARCADOR TAMBIÉN AVISA
//  ────────────────────────────────────────────────────────────────────────
//  Reporte del autor (captura 8504): al sumar un gol al VISITANTE desde el
//  marcador superior —sin plantilla ni dorsal— el marcador subía pero no
//  salía ningún aviso flotante ni alarma en el panel en vivo.
//
//  ⚠️ ERA MÁS ANCHO DE LO QUE PARECÍA: NINGUNO de los tres caminos de
//  `changeScore` emitía suceso, ni siquiera eligiendo goleador de la lista.
//  El único gol que avisaba era el de la ficha del jugador
//  (`player-actions.js`), que sí llama a `_registerMatchEvent`. Desde el
//  marcador, `logEvent()` sólo escribe en el historial del jugador — no
//  emite nada — así que el panel en vivo no se enteraba nunca.
//
//  Los tres casos son: goleador elegido, "0 · Gol No Asignado" y equipo SIN
//  plantilla (el visitante, que es el del reporte).
//
//  🔑 `_registerMatchEvent` vive en player-actions.js, que es un script
//  CLÁSICO y carga ANTES que éste, así que aquí es una global. Con guarda
//  `typeof` de todos modos: varios guards extraen estas funciones y las
//  ejecutan sueltas, y una llamada pelada las reventaría.
function _avisaGolDesdeMarcador(team, autor) {
    try {
        if (typeof _registerMatchEvent !== 'function') return;
        var nombre = (typeof TEAM_NAMES !== 'undefined')
            ? (team === 'home' ? TEAM_NAMES.home : TEAM_NAMES.away) : '';
        // Sin nombre de club configurado se dice LOCAL/VISITANTE, que es lo que
        // pidió el autor: el aviso tiene que decir QUIÉN ha marcado aunque no
        // haya ni plantilla ni dorsal.
        if (!nombre) nombre = (team === 'home') ? 'LOCAL' : 'VISITANTE';
        // Mismo formato que el gol con ficha (`GOL · <quién>`): el visor recorta
        // por ' · ' para sacar el autor, así que respetarlo importa.
        var texto = 'GOL · ' + (autor || nombre);
        _registerMatchEvent('goal', texto, '⚽', undefined,
                            { team: (team === 'away' ? 'away' : 'home'), teamName: nombre });
    } catch (e) { /* un aviso nunca puede impedir que se sume el gol */ }
}

// ⚽❌ v789 · Y AL QUITAR UN GOL, TAMBIÉN SE AVISA (implementar.txt 2026-10-08,
// decisión del autor). Antes el visor y el panel de familias cantaban el gol y
// luego el marcador bajaba sin explicación. Mismo formato `PALABRA · quién`.
function _avisaGolAnulado(team, autor) {
    try {
        if (typeof _registerMatchEvent !== 'function') return;
        var nombre = (typeof TEAM_NAMES !== 'undefined')
            ? (team === 'home' ? TEAM_NAMES.home : TEAM_NAMES.away) : '';
        if (!nombre) nombre = (team === 'home') ? 'LOCAL' : 'VISITANTE';
        _registerMatchEvent('goal_cancelled', 'GOL ANULADO · ' + (autor || nombre), '❌', undefined,
                            { team: (team === 'away' ? 'away' : 'home'), teamName: nombre });
    } catch (e) { /* un aviso nunca puede impedir que se quite el gol */ }
}

function changeScore(team, delta) {
    // 🔴 v716 · UNA SOLA PREGUNTA para los tres bloqueos («partido en juego»),
    // en vez de tres `!isRunning` por su cuenta. El bloqueo en sí es correcto
    // —un gol necesita un minuto— y lo que fallaba era la RESPUESTA: el reloj
    // corría con `isRunning` en false, así que el aviso salía con el partido en
    // marcha (IMG_0584). Ver la nota larga en js/match/timer/core.js.
    if (typeof window.cronosPartidoEnJuego === 'function'
        ? !window.cronosPartidoEnJuego() : !isRunning) {
        alert("⚠️ No se pueden sumar o quitar goles con el cronómetro del partido detenido. Debe iniciar o reanudar el partido.");
        return;
    }

    const el = document.getElementById(`score-${team}`);
    const current = parseInt(el.textContent) || 0;
    const next = Math.max(0, current + delta);
    // v471 · ¿se ha llegado a anotar un gol? El prompt se puede cancelar, así
    // que sumar `delta > 0` no garantiza que haya gol: sin esto se mandaría un
    // envío inmediato por un gol que el entrenador acaba de descartar.
    let _golAnotado = false;
    let _golAnulado = false;

    if (delta > 0) {
        const teamPlayers = players.filter(p => p.team === team);
        if (teamPlayers.length > 0) {
            // ══════════════════════════════════════════════════════════
            //  ⚽ v789 · SÓLO MARCA QUIEN ESTÁ EN EL CAMPO
            //  Encargo del autor (implementar.txt 2026-10-08, capturas
            //  11249-11250): la lista ofrecía también el BANQUILLO
            //  («[BAN] 4 - SANTI») y se le podía dar un gol a quien no
            //  había jugado. La ficha del jugador ya lo impedía
            //  (`_requireOnField`, player-actions.js); el marcador no.
            //  Ahora la lista es sólo de jugadores en el campo, y un número
            //  que no esté en ella NO suma nada.
            //  ⚠️ QUITAR un gol sigue alcanzando a cualquiera que lo tenga
            //  (más abajo): es la vía para corregir uno mal puesto.
            const enCampo = teamPlayers.filter(p => p.status === 'field');
            const listLines = enCampo.map((p, i) =>
                `${i + 1}. ${p.number} - ${p.name}`
            ).join('\n');
            const answer = prompt(
                `⚽ GOL de ${team === 'home' ? TEAM_NAMES.home : TEAM_NAMES.away}\n¿Quién ha marcado? (escribe el número de la lista · sólo jugadores EN EL CAMPO)\n\n0. Gol No Asignado / Propia Puerta\n${listLines}`, ''
            );
            if (answer !== null && answer.trim() !== '') {
                const idx = parseInt(answer) - 1;
                if (!isNaN(idx) && idx >= 0 && idx < enCampo.length) {
                    const scorer = enCampo[idx];
                    scorer.goals = (scorer.goals || 0) + 1;
                    if (typeof logEvent === 'function') {
                        logEvent(scorer, `GOL (${scorer.goals}º)`);
                    }
                    // v471 · caso 1 · goleador elegido de la lista.
                    _avisaGolDesdeMarcador(team, scorer.name);
                    _golAnotado = true;
                    renderPlayers();
                } else if (answer.trim() === '0' || idx === -1) {
                    if (!window._cronosExtraGoals) window._cronosExtraGoals = { home: 0, away: 0 };
                    window._cronosExtraGoals[team]++;
                    if (typeof showToast === 'function') showToast(`⚽ Gol no asignado sumado a ${team === 'home' ? TEAM_NAMES.home : TEAM_NAMES.away}`, 3000);
                    // v471 · caso 2 · gol sin autor, con plantilla presente.
                    _avisaGolDesdeMarcador(team, null);
                    _golAnotado = true;
                } else {
                    // v789 · número fuera de la lista (p. ej. el de un jugador
                    // del banquillo): no se suma nada y se dice por qué.
                    alert('⛔ Número no válido. Sólo se puede asignar el gol a un jugador que esté EN EL CAMPO ' +
                          '(o 0 para Gol No Asignado). No se ha sumado ningún gol.');
                }
                syncScoreFromPlayers(team);
            }
        } else {
            if (!window._cronosExtraGoals) window._cronosExtraGoals = { home: 0, away: 0 };
            window._cronosExtraGoals[team]++;
            // v471 · caso 3 · EQUIPO SIN PLANTILLA. Es el del reporte: el
            // visitante al que no se le ha cargado convocatoria. Aquí no hay a
            // quién preguntar, así que el gol es del equipo y así se anuncia.
            _avisaGolDesdeMarcador(team, null);
            _golAnotado = true;
            syncScoreFromPlayers(team);
        }
    } else {
        // Quitar gol (delta < 0)
        const teamPlayers = players.filter(p => p.team === team);
        if (teamPlayers.length > 0) {
            const scorers = teamPlayers.filter(p => (p.goals || 0) > 0);
            const extraGoals = window._cronosExtraGoals && window._cronosExtraGoals[team] ? window._cronosExtraGoals[team] : 0;
            
            if (scorers.length === 1 && extraGoals === 0) {
                scorers[0].goals--;
                if (typeof logEvent === 'function') {
                    logEvent(scorers[0], `GOL ANULADO (Quedan: ${scorers[0].goals})`);
                }
                _avisaGolAnulado(team, scorers[0].name);   // v789
                _golAnulado = true;
                renderPlayers();
                syncScoreFromPlayers(team);
            } else if (scorers.length === 0 && extraGoals > 0) {
                window._cronosExtraGoals[team]--;
                if (typeof showToast === 'function') showToast(`⚽ Gol no asignado anulado a ${team === 'home' ? TEAM_NAMES.home : TEAM_NAMES.away}`, 3000);
                _avisaGolAnulado(team, null);   // v789
                _golAnulado = true;
                syncScoreFromPlayers(team);
            } else if (scorers.length > 0 || extraGoals > 0) {
                const listLines = scorers.map((p, i) =>
                    `${i + 1}. Dorsal ${p.number} - ${p.name} (Goles: ${p.goals})`
                ).join('\n');
                let promptMsg = `⚽ QUITAR GOL de ${team === 'home' ? TEAM_NAMES.home : TEAM_NAMES.away}\n¿A quién le quitamos el gol? (escribe el número de la lista`;
                if (extraGoals > 0) {
                    promptMsg += `, o '0' para quitar Gol No Asignado)\n\n0. Gol No Asignado / Propia Puerta (${extraGoals} goles)\n`;
                } else {
                    promptMsg += `)\n\n`;
                }
                promptMsg += listLines;
                
                const answer = prompt(promptMsg, '');
                if (answer !== null && answer.trim() !== '') {
                    const idx = parseInt(answer) - 1;
                    if (!isNaN(idx) && idx >= 0 && idx < scorers.length) {
                        const scorer = scorers[idx];
                        scorer.goals--;
                        if (typeof logEvent === 'function') {
                            logEvent(scorer, `GOL ANULADO (Quedan: ${scorer.goals})`);
                        }
                        _avisaGolAnulado(team, scorer.name);   // v789
                        _golAnulado = true;
                        renderPlayers();
                    } else if ((answer.trim() === '0' || idx === -1) && extraGoals > 0) {
                        window._cronosExtraGoals[team]--;
                        if (typeof showToast === 'function') showToast(`⚽ Gol no asignado anulado a ${team === 'home' ? TEAM_NAMES.home : TEAM_NAMES.away}`, 3000);
                        _avisaGolAnulado(team, null);   // v789
                        _golAnulado = true;
                    }
                    syncScoreFromPlayers(team);
                }
            } else {
                el.textContent = next;
            }
        } else {
            if (window._cronosExtraGoals && window._cronosExtraGoals[team] > 0) {
                window._cronosExtraGoals[team]--;
                _avisaGolAnulado(team, null);   // v789 · equipo sin plantilla
                _golAnulado = true;
                syncScoreFromPlayers(team);
            } else {
                el.textContent = next;
            }
        }
    }

    // v471 · UN GOL VA INMEDIATO, no por el throttle de 500 ms. Es la misma
    // decisión que ya tenía la ficha del jugador desde v225: el marcador del
    // panel en vivo no puede ir medio segundo por detrás del campo. El resto de
    // ajustes (quitar un gol) siguen agrupándose, que no corre prisa.
    // v789 · …salvo ANULAR un gol: su aviso tiene que llegar tan rápido como
    // llegó el del gol, o la familia ve bajar el marcador sin saber por qué.
    if ((_golAnotado || _golAnulado) && typeof window.liveSyncFlushNow === 'function') {
        window.liveSyncFlushNow();
    } else if (typeof liveSyncOnAction === 'function') {
        liveSyncOnAction();
    }
}

async function exportData() {
    const allPlayers = [...players];
    const processedPlayers = allPlayers.map(p => {
        const shiftsH1 = [], shiftsH2 = [];
        let descanso = "", currentEntry = null, currentHalf = "";
        // E5 (punto D): saneo defensivo para informes ya guardados antes del guard
        // de idempotencia. Si history trae pares Entra/Sale duplicados (mismo
        // minuto), el emparejador generaba columnas de entrada/salida repetidas.
        // pushShift descarta un turno idéntico (mismo in+out) al último ya añadido,
        // de modo que cada entrada/salida aparece exactamente una vez.
        const pushShift = (arr, shift) => {
            const last = arr[arr.length - 1];
            if (last && last.in === shift.in && last.out === shift.out) return; // duplicado → omitir
            arr.push(shift);
        };
        const hasImplicitStart = (p.history.length > 0 && p.history[0].includes('Sale')) ||
            (p.history.length === 0 && (p.time > 0 || p.status === 'field'));
        if (hasImplicitStart) { currentEntry = "00:00"; currentHalf = "1ªP"; }
        p.history.forEach(h => {
            const timeMatch = h.match(/(\d{2}:\d{2})/);
            const halfMatch = h.match(/\(([^)]+)\)/);
            const timestamp = timeMatch ? timeMatch[1] : "";
            const halfLabel = halfMatch ? halfMatch[1] : "";
            if (h.includes('Entra')) { currentEntry = timestamp; currentHalf = halfLabel; }
            else if (h.includes('Sale')) {
                if (halfLabel === 'DESCANSO') {
                    descanso = timestamp;
                    pushShift(shiftsH1, { in: currentEntry || "00:00", out: timestamp });
                    currentEntry = null; currentHalf = "";
                } else if (currentHalf === '2ªP' || halfLabel === '2ªP') {
                    if (currentEntry) { pushShift(shiftsH2, { in: currentEntry, out: timestamp }); currentEntry = null; currentHalf = ""; }
                } else {
                    if (currentEntry) { pushShift(shiftsH1, { in: currentEntry, out: timestamp }); currentEntry = null; currentHalf = ""; }
                }
            }
        });
        if (currentEntry) {
            if (currentHalf === '2ªP') pushShift(shiftsH2, { in: currentEntry, out: "" });
            else pushShift(shiftsH1, { in: currentEntry, out: "" });
        }
        // Extraer eventos del historial (goles, tarjetas, lesión) con minuto
        const events = [];
        // ⚽❌ v789 · «GOL ANULADO» contenía la palabra GOL y se contaba como
        // OTRO gol. Ahora cada anulación se empareja con su gol (regla única de
        // js/core/utils.js): ese gol sale como GOL ANULADO y la fila de la
        // anulación no se repite.
        const _anul = (typeof window !== 'undefined' && typeof window.cronosGolesAnulados === 'function')
            ? window.cronosGolesAnulados(p.history) : null;
        p.history.forEach((h, _i) => {
            const timeMatch = h.match(/(\d{2}:\d{2})/);
            const halfMatch = h.match(/\(([^)]+)\)/);
            const t = timeMatch ? timeMatch[1] : '';
            const half = halfMatch ? halfMatch[1] : '';
            if (h.includes('GOL')) {
                if (_anul && _anul.anulaciones.has(_i)) { /* ya dicha en su gol */ }
                else if ((_anul && _anul.anulados.has(_i)) || /ANULAD/i.test(h))
                    events.push({ type: 'GOL ANULADO', time: t, half });
                else events.push({ type: 'GOL', time: t, half });
            }
            if (h.includes('AMARILLA'))        events.push({ type: 'AMARILLA', time: t, half });
            if (h.includes('ROJA'))            events.push({ type: 'ROJA',     time: t, half });
            if (h.includes('LESIÓN'))          events.push({ type: 'LESIÓN',   time: t, half });
        });
        return { ...p, shiftsH1, shiftsH2, descanso, events };
    });

    // ── Construir mapa de colores para sustituciones emparejadas ──────────
    // Paleta de 10 colores distinguibles (fondo claro para texto negro)
    const SUB_COLORS = [
        '#FFD700','#90EE90','#87CEEB','#FFB6C1','#DDA0DD',
        '#F0E68C','#98FB98','#ADD8E6','#FFA07A','#B0C4DE'
    ];
    const subColorMap = {}; // subId → color
    let subColorIdx   = 0;

    // Recorrer historial de todos los jugadores para asignar color por subId
    processedPlayers.forEach(p => {
        p.history.forEach(h => {
            const subMatch = h.match(/#(\d+)/);
            if (subMatch) {
                const sid = subMatch[1];
                if (!subColorMap[sid]) {
                    subColorMap[sid] = SUB_COLORS[subColorIdx % SUB_COLORS.length];
                    subColorIdx++;
                }
            }
        });
    });

    // Añadir color a cada shift del jugador
    processedPlayers.forEach(p => {
        // Buscar subIds en el historial y asociarlos a los shifts
        let h1idx = 0, h2idx = 0;
        p.history.forEach(h => {
            const subMatch = h.match(/#(\d+)/);
            const color    = subMatch ? subColorMap[subMatch[1]] : null;
            const half     = h.match(/\(([^)]+)\)/)?.[1] || '';
            if (h.includes('Entra') || h.includes('Sale')) {
                if (half === '2ªP') {
                    if (p.shiftsH2[h2idx]) { p.shiftsH2[h2idx].color = color; h2idx++; }
                } else {
                    if (p.shiftsH1[h1idx]) { p.shiftsH1[h1idx].color = color; h1idx++; }
                }
            }
        });
    });

    const maxH1 = Math.max(...processedPlayers.map(p => p.shiftsH1.length), 1);
    const maxH2 = Math.max(...processedPlayers.map(p => p.shiftsH2.length), 1);
    const totalCols = 5 + (maxH1 * 2) + 1 + (maxH2 * 2) + 1;
    const q = (v) => `"${(v || "").toString().replace(/"/g, '""')}"`;
    const makeRow = (cells) => { const r = [...cells]; while (r.length < totalCols) r.push(""); return r.map(q).join(";") + "\n"; };

    let csvContent = "sep=;\n";
    const date = new Date().toLocaleDateString();
    const mode = currentMode === 'f7' ? 'Futbol 7' : 'Futbol 11';
    const homeName = TEAM_NAMES.home, awayName = TEAM_NAMES.away;
    const scoreHome = document.getElementById('score-home').textContent;
    const scoreAway = document.getElementById('score-away').textContent;
    const totalElapsed = masterTimeH1 + masterTimeH2;

    csvContent += makeRow(["FECHA", date]);
    csvContent += makeRow(["MODO", mode]);
    csvContent += makeRow(["ENCUENTRO", `${homeName} vs ${awayName}`]);
    csvContent += makeRow(["RESULTADO", `${scoreHome} - ${scoreAway}`]);
    csvContent += makeRow(["TIEMPO GLOBAL", formatTime(totalElapsed)]);
    csvContent += makeRow([]);

    const sectionRow = ["","","","",""];
    sectionRow.push("=== 1ª PARTE ===");
    for (let i = 1; i < maxH1 * 2; i++) sectionRow.push("");
    sectionRow.push("=== DESCANSO ===");
    sectionRow.push("=== 2ª PARTE ===");
    for (let i = 1; i < maxH2 * 2; i++) sectionRow.push("");
    sectionRow.push("");
    csvContent += makeRow(sectionRow);

    const headers = ["EQUIPO","DORSAL","NOMBRE","GOLES","TARJETAS","LESION",
                      "EVENTOS (minuto - tipo)"];
    for (let i = 1; i <= maxH1; i++) headers.push(`ENTRADA ${i}`, `SALIDA ${i}`);
    headers.push("MIN. DESCANSO");
    for (let i = 1; i <= maxH2; i++) headers.push(`ENTRADA ${i}`, `SALIDA ${i}`);
    headers.push("TIEMPO TOTAL");
    csvContent += makeRow(headers);

    const sortedPlayers = [...processedPlayers].sort((a, b) => {
        if (a.team !== b.team) return a.team === 'home' ? -1 : 1;
        return a.number - b.number;
    });

    sortedPlayers.forEach(p => {
        const teamName = p.team === 'home' ? TEAM_NAMES.home : TEAM_NAMES.away;
        const cardDisplay = p.cards === 'ninguna' ? "" : (p.cards === 'amarilla' ? "AMARILLA" : "ROJA");
        const injuryDisplay = p.injured ? 'SI' : '';
        const eventsDisplay = (p.events || [])
            .map(e => e.time + ' (' + e.half + ') ' + e.type)
            .join(' | ');
        const rowCells = [teamName, p.number, p.name, p.goals || 0, cardDisplay,
                          injuryDisplay, eventsDisplay];
        // Añadir número de cambio (C1, C2...) junto al minuto para identificar pares
        const getShiftLabel = (s) => {
            if (!s) return ['', ''];
            const changeNum = s.color ? ' (C' + (Object.values(subColorMap).indexOf(s.color) + 1) + ')' : '';
            return [s.in ? s.in + changeNum : '', s.out ? s.out + changeNum : ''];
        };
        for (let i = 0; i < maxH1; i++) { const sl = getShiftLabel(p.shiftsH1[i]); rowCells.push(sl[0], sl[1]); }
        rowCells.push(p.descanso || '');
        for (let i = 0; i < maxH2; i++) { const sl = getShiftLabel(p.shiftsH2[i]); rowCells.push(sl[0], sl[1]); }
        rowCells.push(formatTime(p.time));
        csvContent += makeRow(rowCells);
    });

    // Añadir leyenda de cambios al final del CSV
    if (Object.keys(subColorMap).length > 0) {
        csvContent += makeRow([]);
        csvContent += makeRow(['=== LEYENDA DE CAMBIOS ===']);
        csvContent += makeRow(['CAMBIO', 'JUGADOR QUE SALE', 'JUGADOR QUE ENTRA', 'MINUTO']);
        Object.entries(subColorMap).forEach(([sid, color], idx) => {
            const paired = processedPlayers.filter(p =>
                p.history.some(h => h.includes('#' + sid))
            );
            const salida  = paired.find(p => p.history.some(h => h.includes('#' + sid) && h.includes('Sale')));
            const entrada = paired.find(p => p.history.some(h => h.includes('#' + sid) && h.includes('Entra')));
            const timeMatch = (salida || entrada)?.history
                .find(h => h.includes('#' + sid))?.match(/(\d{2}:\d{2})/);
            csvContent += makeRow([
                'C' + (idx + 1),
                salida  ? salida.number  + ' ' + salida.name  : '',
                entrada ? entrada.number + ' ' + entrada.name : '',
                timeMatch ? timeMatch[1] : ''
            ]);
        });
    }

    const metaEl = document.getElementById('report-metadata');
    const bodyEl = document.getElementById('report-players-body');
    metaEl.innerHTML = `
        <div><strong>Fecha:</strong> ${date}</div>
        <div><strong>Partido:</strong> ${homeName} vs ${awayName}</div>
        <div><strong>Resultado:</strong> ${scoreHome} - ${scoreAway}</div>
        <div><strong>Competición:</strong> ${mode}</div>
        <div><strong>Tiempo Global:</strong> ${formatTime(totalElapsed)}</div>
    `;
    bodyEl.innerHTML = sortedPlayers.map(p => {
        const teamName = p.team === 'home' ? TEAM_NAMES.home : TEAM_NAMES.away;
        const cardDisplay = p.cards === 'ninguna' ? "" : (p.cards === 'amarilla' ? "🟨 AMARILLA" : "🟥 ROJA");
        // Generar celdas de entrada/salida con colores de sustitución
        const makeShiftCells = (shifts) => shifts.map(s => {
            const bg    = s && s.color ? s.color : 'transparent';
            const style = `border:1px solid #ddd;padding:6px 8px;text-align:center;background:${bg};font-weight:${s&&s.color?'700':'400'};font-size:0.82rem;`;
            const inVal  = s ? s.in  : '';
            const outVal = s ? s.out : '';
            return `<td style="${style}">${inVal}</td><td style="${style}">${outVal}</td>`;
        }).join('');

        return `<tr>
            <td style="border:1px solid #ddd;padding:8px;">${teamName}</td>
            <td style="border:1px solid #ddd;padding:8px;text-align:center;font-weight:700;">${p.number}</td>
            <td style="border:1px solid #ddd;padding:8px;">${p.name}</td>
            <td style="border:1px solid #ddd;padding:8px;text-align:center;">${p.goals || 0}</td>
            <td style="border:1px solid #ddd;padding:8px;text-align:center;">${cardDisplay}</td>
            <td style="border:1px solid #ddd;padding:8px;text-align:center;">${p.injured ? '🚑' : '-'}</td>
            <td style="border:1px solid #ddd;padding:8px;font-size:0.8rem;color:#333;">
                ${(p.events||[]).map(e =>
                    e.time + '(' + e.half + ') ' +
                    // v218: etiqueta en MAYÚSCULAS junto al emoji.
                    (e.type==='GOL' ? '⚽ GOL' : e.type==='GOL ANULADO' ? '❌ GOL ANULADO (no computa)' : e.type==='AMARILLA' ? '🟨 TARJETA' : e.type==='ROJA' ? '🟥 TARJETA' : '🚑 LESIÓN')
                ).join('  ')}
            </td>
            ${makeShiftCells(p.shiftsH1.concat(Array(maxH1 - p.shiftsH1.length).fill(null)))}
            <td style="border:1px solid #ddd;padding:8px;text-align:center;">${p.descanso||''}</td>
            ${makeShiftCells(p.shiftsH2.concat(Array(maxH2 - p.shiftsH2.length).fill(null)))}
            <td style="border:1px solid #ddd;padding:8px;text-align:right;">${formatTime(p.time)}</td>
        </tr>`;
    }).join('');

    // Añadir leyenda de colores de sustituciones al informe imprimible
    const legendEl = document.getElementById('report-sub-legend');
    if (legendEl) {
        const usedColors = Object.entries(subColorMap);
        if (usedColors.length > 0) {
            // Encontrar qué jugadores comparten cada color
            const pairsByColor = {};
            usedColors.forEach(([sid, color]) => {
                const paired = processedPlayers.filter(p =>
                    p.history.some(h => h.includes('#' + sid))
                ).map(p => p.name || ('Jugador ' + p.number));   // v218: sin número, solo nombre
                pairsByColor[color] = paired;
            });
            legendEl.innerHTML = '<strong style="font-size:0.85rem;">🔄 Leyenda de sustituciones:</strong><br>' +
                Object.entries(pairsByColor).map(([color, names]) =>
                    `<span style="display:inline-flex;align-items:center;gap:5px;
                                  margin:3px 8px 3px 0;padding:3px 8px;
                                  background:${color};border-radius:4px;
                                  font-size:0.78rem;font-weight:700;color:#000;">
                        ${names.join(' ⇄ ')}
                    </span>`
                ).join('');
        } else {
            legendEl.innerHTML = '';
        }
    }

    window.print();

    // --- DESCARGA LOCAL (copia para el entrenador) ---
    const blob = new Blob(["\uFEFF" + csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `cronos_${homeName}_vs_${awayName}_${Date.now()}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);

    // ── v671 · AQUÍ SE ABRÍA WHATSAPP AUTOMÁTICAMENTE AL DESCARGAR ──
    //  Se componía un resumen del partido y se abría una ventana de wa.me
    //  por cada número configurado. Retirado con el resto del canal: la
    //  descarga del informe ya no dispara ningún envío.
    showToast('✅ Informe descargado');

    // ── EMAIL: alternativo con mailto (correo personal, sin cuentas extra) ──
    const emailRecipients = [emailConfig.directorEmail, emailConfig.directorEmail2]
        .filter(e => e && e.includes('@')).join(',');
    if (emailRecipients) {
        // ⚠️ v758 · v671 retiró WhatsApp y con él `waMsg` y `waNumbers`, pero
        //    este correo los seguía usando: ReferenceError en cuanto había un
        //    correo de director configurado, y el correo no se abría nunca.
        //    El resumen se compone aquí, en texto plano, como era antes.
        const lineas = sortedPlayers.filter(p => p.team === 'home').map(p => {
            const card    = p.cards === 'amarilla' ? ' 🟨' : p.cards === 'roja' ? ' 🟥' : '';
            const goals   = p.goals > 0 ? ' ⚽×' + p.goals : '';
            const injured = p.injured ? ' 🚑' : '';
            return p.name + ' — ' + formatTime(p.time) + goals + card + injured;
        });
        const resumen = 'INFORME — Chronos Fútbol\n' +
            date + '  |  ' + mode + '\n' +
            homeName + ' ' + scoreHome + ' - ' + scoreAway + ' ' + awayName + '\n' +
            'Tiempo global: ' + formatTime(totalElapsed) + '\n\n' +
            lineas.join('\n');
        const subj = encodeURIComponent('📊 Informe ' + homeName + ' ' + scoreHome +
                     '-' + scoreAway + ' ' + awayName + ' · ' + date);
        window.open('mailto:' + emailRecipients + '?subject=' + subj + '&body=' + encodeURIComponent(resumen));
    }

}

