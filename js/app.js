// ============================================================
//  SINT — Aplicación: interfaz, MIDI, secuenciador, piano roll
// ============================================================
import { Sintetizador, PARAMS_DEF, PRESETS, PRESETS_PIANO, ONDAS, presetAleatorio, GM, FAMILIAS_GM, BANCOS, nombreGM, presetGM, eventosMuestras } from './motor.js';
import { exportarMIDI, importarMIDI } from './smf.js';

const $ = id => document.getElementById(id);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const NOMBRES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
const nombreNota = n => NOMBRES[((n % 12) + 12) % 12] + (Math.floor(n / 12) - 1);
const esNegra = n => [1, 3, 6, 8, 10].includes(((n % 12) + 12) % 12);
const COLORES = ['#ffb347', '#4fd1c5', '#ff6b8b', '#9d8cff', '#7ee081', '#5fb4ff', '#ffd95a', '#ff8a3d', '#c77dff', '#64e3a1', '#ff5e5e', '#a3c4ff'];
const LOOKAHEAD = 0.12;
const PRESET_INICIAL = 'Piano de cola';

// ---------------- estado ----------------
const E = {
  bpm: 120, compas: 4, pistas: [], sel: 0,
  loop: false, loopIni: 0, loopFin: 16,
  metro: true, cuenta: 1, sobre: true, cuantAuto: false,
  grilla: 0.25, fuerza: 100
};
let ctx = null, master, analizador, destinoGrab, metroGain;
const sints = new Map(); // id de pista -> { s: Sintetizador, g: GainNode }
let sigId = 1;

// ============================================================
//  Utilidades de interfaz
// ============================================================
let tAviso;
function aviso(msg) {
  const a = $('aviso'); a.textContent = msg; a.classList.add('ver');
  clearTimeout(tAviso); tAviso = setTimeout(() => a.classList.remove('ver'), 2200);
}

function dialogo(titulo, contenidoHTML, botones) {
  return new Promise(res => {
    const d = $('dialogo');
    d.innerHTML = `<div class="caja"><h3>${titulo}</h3>${contenidoHTML}<div class="acciones"></div></div>`;
    const acc = d.querySelector('.acciones');
    botones.forEach(([txt, val, clase]) => {
      const b = document.createElement('button'); b.className = 'btn ' + (clase || ''); b.textContent = txt;
      b.onclick = () => { const inp = d.querySelector('input[type=text]'); d.classList.add('oculto'); res(val === '__input' ? (inp ? inp.value : '') : val); };
      acc.appendChild(b);
    });
    d.classList.remove('oculto');
    const inp = d.querySelector('input[type=text]');
    if (inp) { inp.focus(); inp.select(); inp.onkeydown = e => { if (e.key === 'Enter') acc.lastChild.click(); if (e.key === 'Escape') acc.firstChild.click(); }; }
  });
}
const preguntar = (titulo, valor = '') =>
  dialogo(titulo, `<input type="text" value="${String(valor).replace(/"/g, '&quot;')}">`, [['Cancelar', null], ['Aceptar', '__input', 'acento']]);

function descargar(nombre, datos, tipo) {
  const blob = datos instanceof Blob ? datos : new Blob([datos], { type: tipo });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = nombre; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

// ============================================================
//  Audio
// ============================================================
function iniciarAudio() {
  ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive' });
  master = ctx.createGain(); master.gain.value = 1.3;
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -8; comp.knee.value = 8; comp.ratio.value = 4; comp.attack.value = 0.003; comp.release.value = 0.2;
  analizador = ctx.createAnalyser(); analizador.fftSize = 2048;
  // limitador final: deja subir el volumen sin que se sature
  const lim = ctx.createDynamicsCompressor();
  lim.threshold.value = -2; lim.knee.value = 0; lim.ratio.value = 20; lim.attack.value = 0.001; lim.release.value = 0.08;
  master.connect(comp); comp.connect(lim); lim.connect(analizador); analizador.connect(ctx.destination);
  destinoGrab = ctx.createMediaStreamDestination(); analizador.connect(destinoGrab);
  metroGain = ctx.createGain(); metroGain.gain.value = 0.5; metroGain.connect(ctx.destination);
  for (const p of E.pistas) crearSint(p);
  window.SINT = { ctx, analizador };
  setInterval(planificador, 25);
  requestAnimationFrame(cuadro);
}

function crearSint(p) {
  if (!ctx) return;
  const g = ctx.createGain(); g.gain.value = p.vol; g.connect(master);
  const s = new Sintetizador(ctx, g, p.params);
  s.setBpm(E.bpm);
  sints.set(p.id, { s, g });
}
const sintDe = p => sints.get(p.id)?.s;

// ============================================================
//  Pistas
// ============================================================
function nuevaPista(datos = {}) {
  const n = E.pistas.length;
  const p = {
    id: datos.id ?? sigId++,
    nombre: datos.nombre || `Pista ${n + 1}`,
    color: datos.color || COLORES[n % COLORES.length],
    preset: datos.preset || PRESET_INICIAL,
    params: { ...PARAMS_DEF, ...(datos.params || buscarPreset(datos.preset || PRESET_INICIAL) || {}) },
    notas: datos.notas || [], ccs: datos.ccs || [], bends: datos.bends || [],
    mute: !!datos.mute, solo: !!datos.solo, vol: datos.vol ?? 0.9, salida: 'interno'
  };
  sigId = Math.max(sigId, p.id + 1);
  E.pistas.push(p);
  crearSint(p);
  return p;
}
const pistaSel = () => E.pistas[E.sel];
const audible = p => E.pistas.some(x => x.solo) ? p.solo : !p.mute;

function seleccionarPista(i) {
  if (i === E.sel && document.querySelector('.pista.sel')) return;
  soltarTodoEnVivo();
  E.sel = clamp(i, 0, E.pistas.length - 1);
  roll.seleccion.clear();
  renderPistas(); refrescarPanel(); refrescarSelectPreset();
}

function renderPistas() {
  const cont = $('listaPistas');
  cont.innerHTML = '';
  E.pistas.forEach((p, i) => {
    const d = document.createElement('div');
    d.className = 'pista' + (i === E.sel ? ' sel' : '');
    d.innerHTML = `
      <div class="color" style="background:${p.color}"></div>
      <div><input class="nombre" value="${p.nombre.replace(/"/g, '&quot;')}"><div class="sonido">${p.preset}${p.salida !== 'interno' ? ' → MIDI externo' : ''}</div></div>
      <div class="botones"><span class="rec-ind">●</span>
        <button class="ms m ${p.mute ? 'on' : ''}" title="Silenciar">M</button>
        <button class="ms s ${p.solo ? 'on' : ''}" title="Solo">S</button>
        <button class="ms x" title="Eliminar pista">✕</button></div>
      <div class="fila2">
        <input type="range" class="vol" min="0" max="1.2" step="0.01" value="${p.vol}" title="Volumen de la pista">
        <select class="salida" title="Salida de la pista"></select>
        <span class="ayuda">${p.notas.length} notas</span>
      </div>`;
    d.onclick = e => { if (!e.target.closest('button,input,select')) seleccionarPista(i); };
    d.querySelector('.nombre').onfocus = () => seleccionarPista(i);
    d.querySelector('.nombre').onchange = e => { p.nombre = e.target.value || p.nombre; guardar(); };
    d.querySelector('.m').onclick = () => { p.mute = !p.mute; renderPistas(); guardar(); };
    d.querySelector('.s').onclick = () => { p.solo = !p.solo; renderPistas(); guardar(); };
    d.querySelector('.x').onclick = async () => {
      if (E.pistas.length === 1) return aviso('Tiene que quedar al menos una pista');
      const ok = await dialogo('¿Eliminar pista?', `<p>Se va a borrar «${p.nombre}» con sus ${p.notas.length} notas.</p>`, [['Cancelar', false], ['Eliminar', true, 'peligro']]);
      if (!ok) return;
      instantanea();
      sints.get(p.id)?.s.destruir(); sints.delete(p.id);
      E.pistas.splice(i, 1);
      E.sel = clamp(E.sel >= i ? E.sel - 1 : E.sel, 0, E.pistas.length - 1);
      renderPistas(); refrescarPanel(); refrescarSelectPreset(); guardar();
    };
    const vol = d.querySelector('.vol');
    vol.oninput = () => { p.vol = +vol.value; const g = sints.get(p.id)?.g; if (g) g.gain.setTargetAtTime(p.vol, ctx.currentTime, 0.02); guardar(); };
    const sal = d.querySelector('.salida');
    sal.innerHTML = '<option value="interno">Sint interno</option>' + [...salidasMidi.values()].map(o => `<option value="${o.id}">→ ${o.name}</option>`).join('');
    sal.value = salidasMidi.has(p.salida) ? p.salida : 'interno';
    sal.onchange = () => {
      soltarTodoEnVivo(); p.salida = sal.value;
      if (p.params.motor === 'gm') midiOutEnviar(p, [0xc0, p.params.gmProg & 127]);
      renderPistas();
    };
    cont.appendChild(d);
  });
  $('rollTitulo').textContent = 'Piano roll · ' + (pistaSel()?.nombre || '');
  $('lblPista').textContent = 'Editando: ' + (pistaSel()?.nombre || '');
}

// ============================================================
//  Panel de perillas
// ============================================================
const pct = v => Math.round(v * 100) + '%';
const seg = v => v < 1 ? Math.round(v * 1000) + 'ms' : v.toFixed(2) + 's';
const ESPEC = {
  gmNivel: { n: 'Nivel', min: 0, max: 2, f: pct },
  gmTransp: { n: 'Transponer', min: -24, max: 24, paso: 1, f: v => (v > 0 ? '+' : '') + v + ' st' },
  gmFino: { n: 'Afinación', min: -50, max: 50, paso: 1, f: v => v + '¢' },
  o1Oct: { n: 'Octava', min: -3, max: 3, paso: 1, f: v => (v > 0 ? '+' : '') + v },
  o1Semi: { n: 'Semitono', min: -12, max: 12, paso: 1, f: v => (v > 0 ? '+' : '') + v },
  o1Fino: { n: 'Fino', min: -50, max: 50, paso: 1, f: v => v + '¢' },
  o1Nivel: { n: 'Nivel', min: 0, max: 1, f: pct },
  o1Voces: { n: 'Unísono', min: 1, max: 9, paso: 1, f: v => v + ' v' },
  o1Detune: { n: 'Desafinar', min: 0, max: 60, f: v => Math.round(v) + '¢' },
  o1Ancho: { n: 'Estéreo', min: 0, max: 1, f: pct },
  o2Oct: { n: 'Octava', min: -3, max: 3, paso: 1, f: v => (v > 0 ? '+' : '') + v },
  o2Semi: { n: 'Semitono', min: -12, max: 12, paso: 1, f: v => (v > 0 ? '+' : '') + v },
  o2Fino: { n: 'Fino', min: -50, max: 50, paso: 1, f: v => v + '¢' },
  o2Nivel: { n: 'Nivel', min: 0, max: 1, f: pct },
  o2Voces: { n: 'Unísono', min: 1, max: 5, paso: 1, f: v => v + ' v' },
  fm: { n: 'FM 2→1', min: 0, max: 1, f: pct },
  subNivel: { n: 'Sub', min: 0, max: 1, f: pct },
  ruido: { n: 'Ruido', min: 0, max: 1, f: pct },
  corte: { n: 'Corte', min: 30, max: 18000, log: true, f: v => v >= 1000 ? (v / 1000).toFixed(1) + 'k' : Math.round(v) + 'Hz' },
  reso: { n: 'Resonancia', min: 0.1, max: 25, log: true, f: v => v.toFixed(1) },
  envFiltro: { n: 'Envolvente', min: -1, max: 1, f: pct },
  segTecla: { n: 'Seg. tecla', min: 0, max: 1, f: pct },
  velFiltro: { n: 'Vel → filtro', min: 0, max: 1, f: pct },
  fA: { n: 'Ataque', min: 0.001, max: 5, log: true, f: seg }, fD: { n: 'Caída', min: 0.005, max: 5, log: true, f: seg },
  fS: { n: 'Sostén', min: 0, max: 1, f: pct }, fR: { n: 'Relajación', min: 0.01, max: 8, log: true, f: seg },
  aA: { n: 'Ataque', min: 0.001, max: 5, log: true, f: seg }, aD: { n: 'Caída', min: 0.005, max: 5, log: true, f: seg },
  aS: { n: 'Sostén', min: 0, max: 1, f: pct }, aR: { n: 'Relajación', min: 0.01, max: 8, log: true, f: seg },
  velAmp: { n: 'Vel → volumen', min: 0, max: 1, f: pct },
  lfoVel: { n: 'Velocidad', min: 0.05, max: 20, log: true, f: v => v.toFixed(2) + 'Hz' },
  lfoTono: { n: '→ Tono', min: 0, max: 100, f: v => Math.round(v) + '¢' },
  lfoFiltro: { n: '→ Filtro', min: 0, max: 4800, f: v => Math.round(v) + '¢' },
  lfoAmp: { n: '→ Volumen', min: 0, max: 1, f: pct },
  lfoPan: { n: '→ Paneo', min: 0, max: 1, f: pct },
  modCantidad: { n: 'Cantidad', min: 0, max: 1, f: pct },
  glide: { n: 'Glide', min: 0, max: 0.6, f: seg },
  rangoBend: { n: 'Rango bend', min: 1, max: 24, paso: 1, f: v => '±' + v + ' st' },
  dist: { n: 'Distorsión', min: 0, max: 1, f: pct },
  coro: { n: 'Coro', min: 0, max: 1, f: pct },
  coroVel: { n: 'Vel. coro', min: 0.05, max: 8, log: true, f: v => v.toFixed(2) + 'Hz' },
  coroProf: { n: 'Prof. coro', min: 0, max: 1, f: pct },
  eco: { n: 'Eco', min: 0, max: 1, f: pct },
  ecoRealim: { n: 'Repeticiones', min: 0, max: 0.92, f: pct },
  ecoTono: { n: 'Tono eco', min: 400, max: 14000, log: true, f: v => v >= 1000 ? (v / 1000).toFixed(1) + 'k' : Math.round(v) + 'Hz' },
  reverb: { n: 'Reverb', min: 0, max: 1, f: pct },
  revTam: { n: 'Tamaño', min: 0.3, max: 8, f: v => v.toFixed(1) + 's' },
  eqGraves: { n: 'Graves', min: -12, max: 12, f: v => v.toFixed(1) + 'dB' },
  eqAgudos: { n: 'Agudos', min: -12, max: 12, f: v => v.toFixed(1) + 'dB' },
  paneo: { n: 'Paneo', min: -1, max: 1, f: v => Math.abs(v) < 0.02 ? 'C' : (v < 0 ? 'I ' : 'D ') + Math.round(Math.abs(v) * 100) },
  volumen: { n: 'Volumen', min: 0, max: 1, f: pct }
};
const OPCIONES = {
  motor: [['sint', 'Sintetizador'], ['gm', 'Instrumento real (MIDI)']],
  gmProg: GM.map((g, i) => [i, nombreGM(i)]),
  gmBanco: BANCOS,
  o1Onda: ONDAS, o2Onda: ONDAS,
  subOnda: [['sine', 'Seno'], ['square', 'Cuadrada']],
  filtroTipo: [['lowpass', 'Pasa bajos'], ['highpass', 'Pasa altos'], ['bandpass', 'Pasa banda'], ['notch', 'Rechaza banda']],
  pendiente: [[12, '12 dB/oct'], [24, '24 dB/oct']],
  lfoOnda: [['sine', 'Seno'], ['triangle', 'Triángulo'], ['square', 'Cuadrada'], ['sawtooth', 'Sierra ↑'], ['rampaBaja', 'Sierra ↓']],
  modDestino: [['vibrato', 'Vibrato'], ['filtro', 'Filtro (wah)'], ['tremolo', 'Trémolo']],
  modo: [['poli', 'Polifónico'], ['mono', 'Mono'], ['legato', 'Legato']],
  ecoTiempo: ['1/2', '1/4.', '1/4', '1/4T', '1/8.', '1/8', '1/8T', '1/16.', '1/16', '1/16T'].map(x => [x, x])
};
const NOM_SELECT = { motor: 'Motor', gmProg: 'Instrumento General MIDI', gmBanco: 'Banco de muestras', o1Onda: 'Onda', o2Onda: 'Onda', subOnda: 'Onda sub', filtroTipo: 'Tipo', pendiente: 'Pendiente', lfoOnda: 'Forma', modDestino: 'Rueda mod →', modo: 'Modo', ecoTiempo: 'Tiempo eco' };
const MODULOS = [
  ['INSTRUMENTO', ['motor', 'gmProg', 'gmBanco', 'gmNivel', 'gmTransp', 'gmFino']],
  ['OSCILADOR 1', ['o1Onda', 'o1Oct', 'o1Semi', 'o1Fino', 'o1Nivel', 'o1Voces', 'o1Detune', 'o1Ancho']],
  ['OSCILADOR 2', ['o2Onda', 'o2Oct', 'o2Semi', 'o2Fino', 'o2Nivel', 'o2Voces', 'fm']],
  ['SUB · RUIDO', ['subOnda', 'subNivel', 'ruido']],
  ['FILTRO', ['filtroTipo', 'pendiente', 'corte', 'reso', 'envFiltro', 'segTecla', 'velFiltro']],
  ['ENVOLVENTE FILTRO', ['fA', 'fD', 'fS', 'fR'], 'f'],
  ['ENVOLVENTE VOLUMEN', ['aA', 'aD', 'aS', 'aR', 'velAmp'], 'a'],
  ['LFO', ['lfoOnda', 'lfoVel', 'lfoTono', 'lfoFiltro', 'lfoAmp', 'lfoPan']],
  ['INTERPRETACIÓN', ['modo', 'glide', 'rangoBend', 'modDestino', 'modCantidad']],
  ['EFECTOS', ['dist', 'coro', 'coroVel', 'coroProf', 'eco', 'ecoTiempo', 'ecoRealim', 'ecoTono', 'reverb', 'revTam']],
  ['SALIDA', ['eqGraves', 'eqAgudos', 'paneo', 'volumen']]
];

const controles = {};
const envCanvas = {};
let aprendiendo = false, objetivoLearn = null;
let mapeos = {};
try { mapeos = JSON.parse(localStorage.getItem('sint.mapeos') || '{}'); } catch (e) { }

const aNorm = (e, v) => e.log ? Math.log(v / e.min) / Math.log(e.max / e.min) : (v - e.min) / (e.max - e.min);
function deNorm(e, n) {
  n = clamp(n, 0, 1);
  let v = e.log ? e.min * Math.pow(e.max / e.min, n) : e.min + n * (e.max - e.min);
  if (e.paso) v = Math.round(v / e.paso) * e.paso;
  return v;
}

function puntoArco(a, r) { const rad = (a - 90) * Math.PI / 180; return [23 + r * Math.cos(rad), 23 + r * Math.sin(rad)]; }
function arco(a0, a1, r) {
  if (Math.abs(a1 - a0) < 0.5) return '';
  const [x0, y0] = puntoArco(a0, r), [x1, y1] = puntoArco(a1, r);
  const grande = Math.abs(a1 - a0) > 180 ? 1 : 0, dir = a1 > a0 ? 1 : 0;
  return `M${x0.toFixed(2)} ${y0.toFixed(2)} A${r} ${r} 0 ${grande} ${dir} ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}

function crearPerilla(k) {
  const e = ESPEC[k];
  const d = document.createElement('div');
  d.className = 'perilla';
  d.innerHTML = `<span class="cc"></span>
    <svg viewBox="0 0 46 46">
      <circle cx="23" cy="23" r="15" fill="url(#gradPerilla)" stroke="#0a0b0e" stroke-width="1.5"/>
      <path class="pista-arco" d="${arco(-135, 135, 20)}" stroke="#2c313c" stroke-width="3.5" fill="none" stroke-linecap="round"/>
      <path class="valor-arco" d="" stroke="#ffb347" stroke-width="3.5" fill="none" stroke-linecap="round"/>
      <line class="aguja" x1="23" y1="23" x2="23" y2="11" stroke="#f2efe7" stroke-width="2.4" stroke-linecap="round"/>
    </svg>
    <div class="nom">${e.n}</div><div class="val"></div>`;
  const svg = d.querySelector('svg'), vArco = d.querySelector('.valor-arco'), aguja = d.querySelector('.aguja'), val = d.querySelector('.val');
  const bipolar = e.min < 0;
  const actualizar = v => {
    const n = clamp(aNorm(e, v), 0, 1);
    const a = -135 + n * 270;
    vArco.setAttribute('d', bipolar ? arco(Math.min(0, a), Math.max(0, a), 20) : arco(-135, a, 20));
    const [x, y] = puntoArco(a, 12);
    aguja.setAttribute('x2', x.toFixed(2)); aguja.setAttribute('y2', y.toFixed(2));
    val.textContent = e.f ? e.f(v) : v.toFixed(2);
  };
  let y0, n0, arrastrando = false;
  svg.addEventListener('pointerdown', ev => {
    if (aprendiendo) { elegirObjetivoLearn(k); return; }
    ev.preventDefault();
    svg.setPointerCapture(ev.pointerId);
    arrastrando = true; y0 = ev.clientY; n0 = aNorm(e, pistaSel().params[k]);
  });
  svg.addEventListener('pointermove', ev => {
    if (!arrastrando) return;
    const sens = ev.shiftKey ? 900 : 180;
    setParam(k, deNorm(e, n0 + (y0 - ev.clientY) / sens));
  });
  svg.addEventListener('pointerup', () => arrastrando = false);
  svg.addEventListener('pointercancel', () => arrastrando = false);
  svg.addEventListener('dblclick', () => setParam(k, PARAMS_DEF[k]));
  svg.addEventListener('wheel', ev => {
    ev.preventDefault();
    const paso = e.paso ? e.paso * Math.sign(-ev.deltaY) : 0;
    if (paso) setParam(k, clamp(pistaSel().params[k] + paso, e.min, e.max));
    else setParam(k, deNorm(e, aNorm(e, pistaSel().params[k]) - Math.sign(ev.deltaY) * (ev.shiftKey ? 0.005 : 0.025)));
  }, { passive: false });
  d.addEventListener('contextmenu', ev => {
    if (!aprendiendo) return;
    ev.preventDefault();
    for (const cc in mapeos) if (mapeos[cc] === k) delete mapeos[cc];
    guardarMapeos(); aviso('Asignación borrada');
  });
  controles[k] = { el: d, actualizar };
  return d;
}

function crearSelector(k) {
  const d = document.createElement('div');
  d.className = 'selector';
  const s = document.createElement('select');
  if (k === 'gmProg') {
    s.innerHTML = FAMILIAS_GM.map((f, fi) => `<optgroup label="${f}">` + GM.slice(fi * 8, fi * 8 + 8).map((g, j) => `<option value="${fi * 8 + j}">${nombreGM(fi * 8 + j)}</option>`).join('') + '</optgroup>').join('');
    s.style.maxWidth = '210px';
  } else s.innerHTML = OPCIONES[k].map(([v, t]) => `<option value="${v}">${t}</option>`).join('');
  s.onchange = () => setParam(k, (k === 'pendiente' || k === 'gmProg') ? +s.value : s.value);
  d.appendChild(s);
  const n = document.createElement('span'); n.className = 'nom'; n.textContent = NOM_SELECT[k] || k;
  d.appendChild(n);
  controles[k] = { el: d, actualizar: v => s.value = String(v) };
  return d;
}

function construirPanel() {
  const panel = $('panelSint');
  panel.innerHTML = `<svg width="0" height="0" style="position:absolute"><defs>
    <radialGradient id="gradPerilla" cx="40%" cy="35%" r="70%"><stop offset="0" stop-color="#4a505e"/><stop offset="1" stop-color="#191c23"/></radialGradient></defs></svg>`;
  for (const [titulo, claves, env] of MODULOS) {
    const m = document.createElement('div');
    m.className = 'modulo';
    m.innerHTML = `<h4>${titulo}</h4><div class="controles"></div>`;
    if (['OSCILADOR 1', 'OSCILADOR 2', 'SUB · RUIDO'].includes(titulo)) m.dataset.solo = 'sint';
    const c = m.querySelector('.controles');
    for (const k of claves) c.appendChild(OPCIONES[k] ? crearSelector(k) : crearPerilla(k));
    if (env) {
      const cv = document.createElement('canvas'); cv.className = 'env'; cv.width = 300; cv.height = 44;
      m.appendChild(cv); envCanvas[env] = cv;
    }
    panel.appendChild(m);
  }
  pintarMapeos();
}

function dibujarEnv(prefijo) {
  const cv = envCanvas[prefijo]; if (!cv) return;
  const p = pistaSel().params, g = cv.getContext('2d');
  const W = cv.width, H = cv.height;
  g.clearRect(0, 0, W, H);
  const A = p[prefijo + 'A'], D = p[prefijo + 'D'], S = p[prefijo + 'S'], R = p[prefijo + 'R'];
  const tot = A + D + 0.4 + R, k = (W - 8) / tot;
  const pts = [[4, H - 4], [4 + A * k, 4], [4 + (A + D) * k, 4 + (1 - S) * (H - 8)], [4 + (A + D + 0.4) * k, 4 + (1 - S) * (H - 8)], [4 + tot * k, H - 4]];
  g.beginPath(); pts.forEach(([x, y], i) => i ? g.lineTo(x, y) : g.moveTo(x, y));
  g.lineTo(4 + tot * k, H - 4); g.closePath();
  g.fillStyle = 'rgba(255,179,71,.12)'; g.fill();
  g.beginPath(); pts.forEach(([x, y], i) => i ? g.lineTo(x, y) : g.moveTo(x, y));
  g.strokeStyle = '#ffb347'; g.lineWidth = 2; g.stroke();
}

function refrescarPanel() {
  const p = pistaSel(); if (!p) return;
  for (const k in controles) controles[k].actualizar(p.params[k]);
  dibujarEnv('f'); dibujarEnv('a');
  refrescarModo();
}
function refrescarModo() {
  const gm = pistaSel().params.motor === 'gm';
  document.querySelectorAll('[data-solo="sint"]').forEach(m => m.classList.toggle('apagado', gm));
  ['gmProg', 'gmBanco', 'gmNivel', 'gmTransp', 'gmFino'].forEach(k => controles[k]?.el.classList.toggle('apagado', !gm));
}

function setParam(k, v, desdeMidi = false) {
  const p = pistaSel();
  p.params[k] = v;
  sintDe(p)?.set(k, v);
  controles[k]?.actualizar(v);
  if (/^[fa][ADSR]$/.test(k)) dibujarEnv(k[0]);
  if (k === 'motor') refrescarModo();
  if (k === 'gmProg' || (k === 'motor' && v === 'gm')) {
    if (k === 'motor') { setParam('gmProg', p.params.gmProg); return; }
    // al elegir otro instrumento, se toma su sonido base (sin perder el banco)
    p.params = { ...PARAMS_DEF, ...presetGM(v, { gmBanco: p.params.gmBanco }) };
    p.preset = nombreGM(v);
    sintDe(p)?.cargar(p.params);
    refrescarPanel(); refrescarSelectPreset(); renderPistasSuave(); guardar();
    return;
  }
  if (!p.preset.endsWith('*')) { p.preset += ' *'; refrescarSelectPreset(); renderPistasSuave(); }
  guardar();
}
let tRenderPistas;
function renderPistasSuave() { clearTimeout(tRenderPistas); tRenderPistas = setTimeout(renderPistas, 150); }

// ---------- MIDI Learn ----------
function elegirObjetivoLearn(k) {
  document.querySelectorAll('.perilla.objetivo').forEach(x => x.classList.remove('objetivo'));
  objetivoLearn = k;
  controles[k].el.classList.add('objetivo');
  $('msgMidi').textContent = `Mové un control de tu teclado para «${ESPEC[k].n}»`;
}
function alternarLearn() {
  aprendiendo = !aprendiendo; objetivoLearn = null;
  $('btnLearn').classList.toggle('activo', aprendiendo);
  document.querySelectorAll('.perilla').forEach(x => x.classList.toggle('aprender', aprendiendo));
  document.querySelectorAll('.perilla.objetivo').forEach(x => x.classList.remove('objetivo'));
  $('msgMidi').textContent = aprendiendo ? 'MIDI Learn: hacé clic en una perilla (clic derecho = borrar asignación)' : 'MIDI Learn terminado';
}
function guardarMapeos() { localStorage.setItem('sint.mapeos', JSON.stringify(mapeos)); pintarMapeos(); }
function pintarMapeos() {
  for (const k in controles) { const cc = controles[k].el.querySelector('.cc'); if (cc) cc.textContent = ''; }
  for (const [cc, k] of Object.entries(mapeos)) { const el = controles[k]?.el.querySelector('.cc'); if (el) el.textContent = 'CC' + cc; }
}

// ============================================================
//  Presets
// ============================================================
let presetsUsuario = {};
try { presetsUsuario = JSON.parse(localStorage.getItem('sint.presets') || '{}'); } catch (e) { }
const GM_NOMBRES = GM.map((g, i) => nombreGM(i));
const listaPresets = () => [
  ...Object.keys(PRESETS_PIANO).map(n => ['p', n]),
  ...Object.keys(PRESETS).map(n => ['f', n]),
  ...GM_NOMBRES.map(n => ['g', n]),
  ...Object.keys(presetsUsuario).map(n => ['u', n])
];
function datosDe(tipo, nombre) {
  if (tipo === 'p') return PRESETS_PIANO[nombre];
  if (tipo === 'f') return PRESETS[nombre];
  if (tipo === 'u') return presetsUsuario[nombre];
  if (tipo === 'g') { const i = GM_NOMBRES.indexOf(nombre); return i >= 0 ? presetGM(i) : null; }
  return null;
}
function buscarPreset(nombre) {
  const e = listaPresets().find(([, n]) => n === nombre);
  return e ? datosDe(e[0], e[1]) : null;
}

function refrescarSelectPreset() {
  const s = $('selPreset');
  const opt = (t, n) => `<option value="${t}:${n.replace(/"/g, '&quot;')}">${n}</option>`;
  const pianos = Object.keys(PRESETS_PIANO).map(n => opt('p', n)).join('');
  const fab = Object.keys(PRESETS).map(n => opt('f', n)).join('');
  const gm = FAMILIAS_GM.map((f, fi) => `<optgroup label="MIDI · ${f}">` + GM_NOMBRES.slice(fi * 8, fi * 8 + 8).map(n => opt('g', n)).join('') + '</optgroup>').join('');
  const mios = Object.keys(presetsUsuario).map(n => opt('u', n)).join('');
  const p = pistaSel();
  const actual = p?.preset || '';
  const base = actual.replace(/ \*$/, '');
  const e = listaPresets().find(([, n]) => n === base);
  const extra = (!e || actual.endsWith('*')) ? `<option value="actual">${actual}</option>` : '';
  s.innerHTML = extra + `<optgroup label="🎹 Pianos">${pianos}</optgroup>` + (mios ? `<optgroup label="⭐ Mis sonidos">${mios}</optgroup>` : '') +
    `<optgroup label="🎛 Sintetizador">${fab}</optgroup>` + gm;
  s.value = extra ? 'actual' : e[0] + ':' + base;
}

function cargarPreset(tipo, nombre) {
  const datos = datosDe(tipo, nombre);
  if (!datos) return;
  aplicarSonido(nombre, datos);
}
function aplicarSonido(nombre, datos) {
  const p = pistaSel();
  p.params = { ...PARAMS_DEF, ...datos };
  p.preset = nombre;
  sintDe(p)?.cargar(p.params);
  refrescarPanel(); refrescarSelectPreset(); renderPistas(); guardar();
}
function presetPorIndice(i) {
  const l = listaPresets(); if (!l.length) return;
  const [t, n] = l[((i % l.length) + l.length) % l.length];
  cargarPreset(t, n);
  aviso('Sonido: ' + n);
}
function indicePresetActual() {
  const base = pistaSel().preset.replace(/ \*$/, '');
  return listaPresets().findIndex(([, n]) => n === base);
}

// ============================================================
//  Entrada en vivo: escala → acorde → arpegiador → sonido / grabación
// ============================================================
const fisicas = new Map();      // id de tecla física -> notas que dispara
let transponer = 0, curvaVel = 'lineal';
let acorde = null, escala = null, tonica = 0;

function curvar(v127) {
  const v = v127 / 127;
  switch (curvaVel) {
    case 'suave': return Math.pow(v, 0.55);
    case 'dura': return Math.pow(v, 1.8);
    case 'fija': return 100 / 127;
    default: return v;
  }
}
function ajustarEscala(n) {
  if (!escala) return n;
  const r = ((n - tonica) % 12 + 12) % 12;
  if (escala.includes(r)) return n;
  for (let d = 1; d < 7; d++) {
    if (escala.includes((r - d + 12) % 12)) return n - d;
    if (escala.includes((r + d) % 12)) return n + d;
  }
  return n;
}

function entradaOn(id, nota, vel) {
  if (!ctx) return;
  if (fisicas.has(id)) entradaOff(id);
  let n = ajustarEscala(nota + transponer);
  const notas = (acorde || [0]).map(i => n + i).filter(x => x >= 0 && x <= 127);
  fisicas.set(id, notas);
  if (arp.on) arpAgregar(notas, vel);
  else notas.forEach(x => tocar(x, vel));
}
function entradaOff(id) {
  const notas = fisicas.get(id);
  if (!notas) return;
  fisicas.delete(id);
  if (arp.on) arpQuitar(notas);
  else notas.forEach(x => soltar(x));
}
function soltarTodoEnVivo() {
  for (const id of [...fisicas.keys()]) entradaOff(id);
  if (arp.on) { arp.tenidas = []; arp.t = null; }
}

// tocar/soltar una nota en la pista elegida (vel 0..1, t = tiempo de audio)
const sonandoVivo = new Map(); // nota -> cantidad
function tocar(nota, vel, t) {
  const p = pistaSel(); if (!p) return;
  const tt = t ?? ctx.currentTime;
  if (p.salida !== 'interno') midiOutNota(p, nota, Math.round(vel * 127), tt);
  else sintDe(p)?.notaOn(nota, vel, tt);
  marcarTecla(nota, true, tt);
  grabOn(nota, Math.max(1, Math.round(vel * 127)), tt);
}
function soltar(nota, t) {
  const p = pistaSel(); if (!p) return;
  const tt = t ?? ctx.currentTime;
  if (p.salida !== 'interno') midiOutNota(p, nota, 0, tt);
  else sintDe(p)?.notaOff(nota, tt);
  marcarTecla(nota, false, tt);
  grabOff(nota, tt);
}
function pedalVivo(on) {
  const p = pistaSel();
  sintDe(p)?.pedal(on);
  if (p.salida !== 'interno') midiOutEnviar(p, [0xb0, 64, on ? 127 : 0]);
  $('btnPedal').classList.toggle('activo', on);
  grabCC(64, on ? 127 : 0);
}
function bendVivo(v) {
  const p = pistaSel();
  sintDe(p)?.bend(v);
  if (p.salida !== 'interno') { const x = Math.round((v + 1) * 8191.5); midiOutEnviar(p, [0xe0, x & 127, (x >> 7) & 127]); }
  grabBend(v);
}
function modVivo(v) {
  const p = pistaSel();
  sintDe(p)?.modRueda(v);
  if (p.salida !== 'interno') midiOutEnviar(p, [0xb0, 1, Math.round(v * 127)]);
  grabCC(1, Math.round(v * 127));
}

// ---------- Arpegiador ----------
const arp = { on: false, latch: false, modo: 'arriba', oct: 2, div: 0.25, gate: 0.7, swing: 0, tenidas: [], vel: 0.8, t: null, paso: 0, abajo: 0, dir: 1 };
function arpAgregar(notas, vel) {
  if (arp.latch && arp.abajo === 0) arp.tenidas = [];
  arp.abajo++;
  for (const n of notas) if (!arp.tenidas.includes(n)) arp.tenidas.push(n);
  arp.vel = vel;
  if (arp.t === null) { arp.t = arranqueArp(); arp.paso = 0; }
}
function arpQuitar(notas) {
  arp.abajo = Math.max(0, arp.abajo - 1);
  if (arp.latch) return;
  arp.tenidas = arp.tenidas.filter(n => !notas.includes(n));
  if (!arp.tenidas.length) arp.t = null;
}
function arranqueArp() {
  const ahora = ctx.currentTime + 0.005;
  if (!reproduciendo) return ahora;
  const b = beatEn(ahora);
  const sig = Math.ceil(b / arp.div - 1e-6) * arp.div;
  return Math.max(ahora, tiempoDeBeat(sig));
}
function secuenciaArp() {
  const base = arp.modo === 'tocado' ? [...arp.tenidas] : [...arp.tenidas].sort((a, b) => a - b);
  let s = [];
  for (let o = 0; o < arp.oct; o++) s.push(...base.map(n => n + 12 * o));
  s = s.filter(n => n <= 127);
  if (arp.modo === 'abajo') s.reverse();
  if (arp.modo === 'arribaAbajo' && s.length > 2) s = s.concat(s.slice(1, -1).reverse());
  return s;
}
function tickArp(horizonte) {
  while (arp.on && arp.t !== null && arp.t < horizonte) {
    const s = secuenciaArp();
    if (!s.length) { arp.t = null; break; }
    const durPaso = arp.div * 60 / E.bpm;
    const t = arp.t + (arp.paso % 2 === 1 ? arp.swing * durPaso : 0);
    let notas;
    if (arp.modo === 'acorde') notas = s;
    else if (arp.modo === 'azar') notas = [s[Math.floor(Math.random() * s.length)]];
    else notas = [s[arp.paso % s.length]];
    const tf = t + durPaso * arp.gate;
    procesarCola(t);
    for (const n of notas) {
      tocar(n, arp.vel, t);
      encolar(tf, tt => soltar(n, tt));
    }
    arp.paso++;
    arp.t += durPaso;
  }
}

// ============================================================
//  MIDI (Web MIDI API)
// ============================================================
let accesoMidi = null;
const salidasMidi = new Map();
let entradaElegida = 'todas', canalElegido = 'omni';
let tLed;

async function iniciarMidi() {
  if (!navigator.requestMIDIAccess) {
    $('msgMidi').textContent = 'Este navegador no tiene Web MIDI (probá Chrome/Edge). Podés tocar con el teclado de la compu.';
    return;
  }
  try {
    accesoMidi = await navigator.requestMIDIAccess({ sysex: false });
  } catch (e) {
    $('msgMidi').textContent = 'No se dio permiso para MIDI'; return;
  }
  accesoMidi.onstatechange = () => listarMidi();
  listarMidi();
}
function listarMidi() {
  const sel = $('selEntrada');
  const previo = sel.value;
  sel.innerHTML = '<option value="todas">Todas</option>';
  let cant = 0;
  for (const inp of accesoMidi.inputs.values()) {
    inp.onmidimessage = m => recibirMidi(m, inp.id);
    sel.innerHTML += `<option value="${inp.id}">${inp.name}</option>`;
    cant++;
  }
  sel.value = [...sel.options].some(o => o.value === previo) ? previo : 'todas';
  salidasMidi.clear();
  for (const o of accesoMidi.outputs.values()) salidasMidi.set(o.id, o);
  $('ledMidi').classList.toggle('conectado', cant > 0);
  $('msgMidi').textContent = cant ? `${cant} dispositivo(s) MIDI conectado(s) ✓` : 'Conectá un teclado MIDI (USB)…';
  renderPistas();
}

function recibirMidi(msg, idEntrada) {
  if (!ctx) return;
  if (entradaElegida !== 'todas' && entradaElegida !== idEntrada) return;
  const [st, d1, d2] = msg.data;
  if (st >= 0xf0) return; // reloj, sysex, etc.
  const tipo = st & 0xf0, canal = st & 15;
  if (canalElegido !== 'omni' && +canalElegido !== canal) return;
  const led = $('ledMidi'); led.classList.add('on'); clearTimeout(tLed); tLed = setTimeout(() => led.classList.remove('on'), 80);

  if (tipo === 0x90 && d2 > 0) { entradaOn('m' + d1, d1, curvar(d2)); info(`Nota ${nombreNota(d1)} vel ${d2}`); }
  else if (tipo === 0x80 || (tipo === 0x90 && d2 === 0)) entradaOff('m' + d1);
  else if (tipo === 0xb0) controlMidi(d1, d2);
  else if (tipo === 0xe0) {
    const v = clamp((((d2 << 7) | d1) - 8192) / 8191, -1, 1);
    bendVivo(v); $('ruedaBend').value = v;
  }
  else if (tipo === 0xc0) {
    const banco = pistaSel().params.motor === 'gm' ? pistaSel().params.gmBanco : 'FluidR3_GM';
    aplicarSonido(nombreGM(d1), presetGM(d1, { gmBanco: banco }));
    info(`Program change ${d1 + 1}: ${GM[d1][1]}`);
  }
  else if (tipo === 0xd0) { /* aftertouch: lo usamos como rueda de modulación */ modVivo(d1 / 127); }
}
function info(t) { if (!aprendiendo) $('msgMidi').textContent = t; }

const CC_POR_DEFECTO = { 7: 'volumen', 10: 'paneo', 74: 'corte', 71: 'reso', 73: 'aA', 72: 'aR', 75: 'aD', 91: 'reverb', 93: 'coro', 5: 'glide', 76: 'lfoVel', 77: 'lfoFiltro', 94: 'eco' };
function controlMidi(cc, val) {
  if (aprendiendo && objetivoLearn) {
    for (const c in mapeos) if (mapeos[c] === objetivoLearn) delete mapeos[c];
    mapeos[cc] = objetivoLearn; guardarMapeos();
    $('msgMidi').textContent = `CC${cc} → ${ESPEC[objetivoLearn].n} ✓ (elegí otra perilla o apagá MIDI Learn)`;
    controles[objetivoLearn].el.classList.remove('objetivo');
    objetivoLearn = null;
    return;
  }
  const k = mapeos[cc] || (cc !== 1 && cc !== 64 ? CC_POR_DEFECTO[cc] : null);
  if (k && ESPEC[k]) { setParam(k, deNorm(ESPEC[k], val / 127), true); info(`CC${cc} → ${ESPEC[k].n}`); return; }
  if (cc === 1) { modVivo(val / 127); $('ruedaMod').value = val / 127; }
  else if (cc === 64) pedalVivo(val >= 64);
  else if (cc === 120 || cc === 123) panico();
  else info(`CC${cc} = ${val} (asignalo con MIDI Learn)`);
}

// ---------- salida MIDI ----------
const perfDe = t => performance.now() + Math.max(0, t - ctx.currentTime) * 1000;
const canalDe = p => { const i = E.pistas.indexOf(p); return (i >= 9 ? i + 1 : i) & 15; };
function midiOutEnviar(p, datos, t) {
  const o = salidasMidi.get(p.salida); if (!o) return;
  datos[0] = (datos[0] & 0xf0) | canalDe(p);
  try { o.send(datos, t !== undefined ? perfDe(t) : undefined); } catch (e) { }
}
function midiOutNota(p, nota, vel, t) {
  midiOutEnviar(p, [vel > 0 ? 0x90 : 0x80, nota, vel], t);
}

// ============================================================
//  Transporte y planificador
// ============================================================
let reproduciendo = false, grabando = false;
let segs = [], programado = 0, posBeat = 0, inicioGrab = 0, pistaGrab = null;
let cola = [];

function encolar(t, fn, deReproduccion = false) { cola.push({ t, fn, rep: deReproduccion }); }
function procesarCola(h) {
  if (!cola.length) return;
  cola.sort((a, b) => a.t - b.t);
  while (cola.length && cola[0].t <= h) { const c = cola.shift(); c.fn(c.t); }
}

function segEn(t) { let s = segs[0]; for (const x of segs) if (x.t <= t) s = x; return s; }
function beatEn(t) {
  if (!reproduciendo || !segs.length) return posBeat;
  const s = segEn(t);
  return s.b + (t - s.t) * E.bpm / 60;
}
function tiempoDeBeat(b, s = segs[segs.length - 1]) { return s.t + (b - s.b) * 60 / E.bpm; }

function play(grabar = false) {
  if (!ctx) return;
  if (ctx.state !== 'running') ctx.resume();
  if (reproduciendo) parar(false);
  if (E.loop && (posBeat >= E.loopFin || posBeat < E.loopIni - 1e-6)) posBeat = E.loopIni;
  const cuenta = grabar ? E.cuenta * E.compas : 0;
  const t0 = ctx.currentTime + 0.08;
  const b0 = posBeat - cuenta;
  segs = [{ t: t0, b: b0 }];
  programado = b0;
  reproduciendo = true;
  grabando = grabar;
  if (grabar) {
    pistaGrab = pistaSel();
    inicioGrab = posBeat;
    instantanea();
    if (!E.sobre) {
      const hasta = E.loop ? E.loopFin : Infinity;
      pistaGrab.notas = pistaGrab.notas.filter(n => n.ini < posBeat || n.ini >= hasta);
    }
  }
  actualizarBotones();
}

function parar(volverAlInicio = true) {
  if (!ctx) return;
  if (!reproduciendo) { if (volverAlInicio) posBeat = 0; actualizarBotones(); return; }
  const ahora = ctx.currentTime;
  const b = beatEn(ahora);
  // cerrar notas que se estaban grabando
  if (grabando) for (const n of [...abiertas.keys()]) grabOff(n, ahora);
  grabando = false;
  reproduciendo = false;
  posBeat = Math.max(0, b);
  // soltar lo que estaba sonando de la reproducción
  const rep = cola.filter(c => c.rep); cola = cola.filter(c => !c.rep);
  rep.forEach(c => c.fn(ahora));
  for (const p of E.pistas) {
    const s = sintDe(p);
    if (s && p !== pistaSel()) s.todasOff();
    if (p.salida !== 'interno') midiOutEnviar(p, [0xb0, 123, 0]);
  }
  if (arp.on && arp.t !== null) arp.t = ctx.currentTime + 0.01;
  guardar(); renderPistas();
  actualizarBotones();
}

function irA(b) {
  const estaba = reproduciendo, conGrab = grabando;
  if (estaba) parar(false);
  posBeat = Math.max(0, b);
  if (estaba) play(conGrab);
}

function actualizarBotones() {
  $('btnPlay').classList.toggle('activo', reproduciendo && !grabando);
  $('btnRec').classList.toggle('activo', grabando);
}

function planificador() {
  if (!ctx) return;
  const h = ctx.currentTime + LOOKAHEAD;
  procesarCola(h);
  tickArp(h);
  if (!reproduciendo) return;
  let guard = 0;
  while (guard++ < 8) {
    const s = segs[segs.length - 1];
    const bHasta = s.b + (h - s.t) * E.bpm / 60;
    if (programado >= bHasta) break;
    if (E.loop && E.loopFin > E.loopIni && programado < E.loopFin && bHasta >= E.loopFin) {
      programarRango(programado, E.loopFin, s);
      const tLoop = tiempoDeBeat(E.loopFin, s);
      segs.push({ t: tLoop, b: E.loopIni });
      programado = E.loopIni;
      continue;
    }
    programarRango(programado, bHasta, s);
    programado = bHasta;
  }
  // limpiar segmentos viejos
  while (segs.length > 2 && segs[1].t < ctx.currentTime - 2) segs.shift();
  procesarCola(h);
}

function finEfectivo(p, n) {
  let fin = n.ini + n.dur;
  const ped = p.ccs.filter(c => c.cc === 64);
  if (!ped.length) return fin;
  let estado = false;
  for (const c of ped) { if (c.t <= fin) estado = c.val >= 64; else break; }
  if (!estado) return fin;
  const suelta = ped.find(c => c.t > fin && c.val < 64);
  return suelta ? suelta.t : fin + 4;
}

function programarRango(b0, b1, s) {
  const bpm = E.bpm;
  // metrónomo
  for (let k = Math.ceil(b0 - 1e-9); k < b1; k++) {
    const enCuenta = grabando && k < inicioGrab;
    if (E.metro || enCuenta) click(tiempoDeBeat(k, s), ((k % E.compas) + E.compas) % E.compas === 0);
  }
  for (const p of E.pistas) {
    if (!audible(p)) continue;
    const sint = sintDe(p);
    for (const n of p.notas) {
      if (n.ini < b0 || n.ini >= b1) continue;
      let fb = finEfectivo(p, n);
      if (E.loop && n.ini < E.loopFin && fb > E.loopFin) fb = E.loopFin;
      const ti = tiempoDeBeat(n.ini, s), tf = Math.max(ti + 0.01, tiempoDeBeat(fb, s));
      procesarCola(ti); // las notas que terminan antes se sueltan primero (importante en mono)
      if (p.salida !== 'interno') {
        midiOutNota(p, n.nota, n.vel, ti);
        encolar(tf, () => midiOutNota(p, n.nota, 0, tf), true);
      } else if (sint) {
        const v = sint.notaOn(n.nota, n.vel / 127, ti);
        if (sint.p.modo === 'poli') {
          v.soltar(tf);
          encolar(tf, tt => { if (tt < tf - 1e-3) v.recortar(tt, false); }, true);
        } else encolar(tf, tt => sint.notaOff(n.nota, tt), true);
      }
      if (p === pistaSel()) { marcarTecla(n.nota, true, ti); marcarTecla(n.nota, false, tf); }
    }
    for (const c of p.ccs) {
      if (c.t < b0 || c.t >= b1) continue;
      const t = tiempoDeBeat(c.t, s);
      if (p.salida !== 'interno') midiOutEnviar(p, [0xb0, c.cc, c.val], t);
      else if (c.cc === 1) sint?.modRueda(c.val / 127, t);
    }
    for (const c of p.bends) {
      if (c.t < b0 || c.t >= b1) continue;
      const t = tiempoDeBeat(c.t, s);
      if (p.salida !== 'interno') { const x = Math.round((c.val + 1) * 8191.5); midiOutEnviar(p, [0xe0, x & 127, (x >> 7) & 127], t); }
      else sint?.bend(c.val, t);
    }
  }
}

function click(t, acento) {
  if (t < ctx.currentTime) return;
  const o = ctx.createOscillator(), g = ctx.createGain();
  o.frequency.value = acento ? 1760 : 1175;
  o.type = 'square';
  const f = ctx.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = o.frequency.value; f.Q.value = 3;
  g.gain.setValueAtTime(0.0001, t);
  g.gain.exponentialRampToValueAtTime(acento ? 0.9 : 0.5, t + 0.002);
  g.gain.exponentialRampToValueAtTime(0.0001, t + 0.06);
  o.connect(f); f.connect(g); g.connect(metroGain);
  o.start(t); o.stop(t + 0.08);
}

// ---------- grabación ----------
const abiertas = new Map();
function grabOn(nota, vel127, t) {
  if (!grabando || pistaSel() !== pistaGrab) return;
  let b = beatEn(t);
  if (b < inicioGrab - 0.5) return;
  if (b < inicioGrab) b = inicioGrab;
  if (abiertas.has(nota)) grabOff(nota, t);
  abiertas.set(nota, { nota, vel: vel127, ini: b });
}
function grabOff(nota, t) {
  const n = abiertas.get(nota);
  if (!n) return;
  abiertas.delete(nota);
  const b = beatEn(t);
  let dur = b - n.ini;
  if (dur <= 0) dur = (E.loop ? E.loopFin : b) - n.ini;
  n.dur = Math.max(0.03, dur);
  if (E.cuantAuto) cuantizarNota(n, E.grilla, 1, false);
  pistaGrab.notas.push(n);
  pistaGrab.notas.sort((a, c) => a.ini - c.ini);
}
let ultimoBend = 0;
function grabCC(cc, val) {
  if (!grabando || pistaSel() !== pistaGrab) return;
  const b = beatEn(ctx.currentTime);
  if (b < inicioGrab) return;
  pistaGrab.ccs.push({ t: b, cc, val });
  pistaGrab.ccs.sort((a, c) => a.t - c.t);
}
function grabBend(v) {
  if (!grabando || pistaSel() !== pistaGrab) return;
  if (Math.abs(v - ultimoBend) < 0.01 && v !== 0) return;
  ultimoBend = v;
  const b = beatEn(ctx.currentTime);
  if (b < inicioGrab) return;
  pistaGrab.bends.push({ t: b, val: v });
  pistaGrab.bends.sort((a, c) => a.t - c.t);
}

// ---------- cuantizar ----------
function cuantizarNota(n, g, fuerza, finales = true) {
  const q = Math.round(n.ini / g) * g;
  const fin = n.ini + n.dur;
  n.ini = Math.max(0, n.ini + (q - n.ini) * fuerza);
  if (finales) {
    const qf = Math.max(n.ini + g, Math.round(fin / g) * g);
    n.dur = (fin + (qf - fin) * fuerza) - n.ini;
  } // si no, se conserva el largo original
}
function cuantizar() {
  const p = pistaSel();
  const objetivo = roll.seleccion.size ? [...roll.seleccion] : p.notas;
  if (!objetivo.length) return aviso('No hay notas para cuantizar');
  instantanea();
  objetivo.forEach(n => cuantizarNota(n, E.grilla, E.fuerza / 100, true));
  aviso(`Cuantizadas ${objetivo.length} notas`);
  guardar();
}

// ============================================================
//  Deshacer / rehacer y proyecto
// ============================================================
const pilaDeshacer = [], pilaRehacer = [];
const datosPistas = () => E.pistas.map(p => ({ id: p.id, nombre: p.nombre, color: p.color, preset: p.preset, params: p.params, notas: p.notas, ccs: p.ccs, bends: p.bends, mute: p.mute, solo: p.solo, vol: p.vol }));
function instantanea() {
  pilaDeshacer.push(JSON.stringify(datosPistas()));
  if (pilaDeshacer.length > 60) pilaDeshacer.shift();
  pilaRehacer.length = 0;
}
function restaurar(json) {
  const arr = JSON.parse(json);
  const ids = new Set(arr.map(d => d.id));
  for (const [id, x] of sints) if (!ids.has(id)) { x.s.destruir(); sints.delete(id); }
  const viejas = new Map(E.pistas.map(p => [p.id, p]));
  E.pistas = [];
  for (const d of arr) {
    const v = viejas.get(d.id);
    if (v && sints.has(d.id)) {
      const cambio = JSON.stringify(v.params) !== JSON.stringify(d.params);
      Object.assign(v, d, { salida: v.salida });
      if (cambio) sintDe(v).cargar(v.params);
      E.pistas.push(v);
    } else nuevaPista(d);
  }
  roll.seleccion.clear();
  E.sel = clamp(E.sel, 0, E.pistas.length - 1);
  renderPistas(); refrescarPanel(); refrescarSelectPreset(); guardar();
}
function deshacer() {
  if (!pilaDeshacer.length) return aviso('Nada para deshacer');
  pilaRehacer.push(JSON.stringify(datosPistas()));
  restaurar(pilaDeshacer.pop()); aviso('Deshecho');
}
function rehacer() {
  if (!pilaRehacer.length) return aviso('Nada para rehacer');
  pilaDeshacer.push(JSON.stringify(datosPistas()));
  restaurar(pilaRehacer.pop()); aviso('Rehecho');
}

const proyectoActual = () => ({ app: 'SINT', version: 1, bpm: E.bpm, compas: E.compas, loop: E.loop, loopIni: E.loopIni, loopFin: E.loopFin, sel: E.sel, pistas: datosPistas() });
let tGuardar;
function guardar() {
  clearTimeout(tGuardar);
  tGuardar = setTimeout(() => {
    try { localStorage.setItem('sint.proyecto', JSON.stringify(proyectoActual())); } catch (e) { console.warn(e); }
  }, 600);
}
function abrirProyecto(pr) {
  soltarTodoEnVivo();
  if (reproduciendo) parar();
  for (const [, x] of sints) x.s.destruir();
  sints.clear();
  E.pistas = [];
  setBpm(pr.bpm || 120);
  E.compas = pr.compas || 4; $('selCompas').value = E.compas;
  E.loop = !!pr.loop; E.loopIni = pr.loopIni ?? 0; E.loopFin = pr.loopFin ?? 16;
  $('chkLoop').checked = E.loop; refrescarLoopUI();
  (pr.pistas || []).forEach(d => nuevaPista(d));
  if (!E.pistas.length) nuevaPista();
  E.sel = clamp(pr.sel || 0, 0, E.pistas.length - 1);
  renderPistas(); refrescarPanel(); refrescarSelectPreset();
}

function setBpm(v) {
  v = clamp(+v || 120, 30, 300);
  if (reproduciendo && ctx) {
    const ahora = ctx.currentTime, b = beatEn(ahora);
    E.bpm = v;
    segs.push({ t: ahora, b });
    programado = Math.max(programado, b);
    // re-anclar lo ya programado: se acepta un pequeño desfase dentro del lookahead
  } else E.bpm = v;
  $('numBpm').value = Math.round(v * 100) / 100;
  for (const [, x] of sints) x.s.setBpm(E.bpm);
  guardar();
}

// ============================================================
//  Piano roll
// ============================================================
const roll = {
  cv: null, g: null, ppb: 48, alto: 12, x0: 0, yTop: 84, teclas: 46, regla: 22,
  seleccion: new Set(), arr: null, portapapeles: [], w: 0, h: 0, dpr: 1, ultimoLargo: 0.25
};
const xDe = b => roll.teclas + (b - roll.x0) * roll.ppb;
const beatDe = x => roll.x0 + (x - roll.teclas) / roll.ppb;
const yDe = n => roll.regla + (roll.yTop - n) * roll.alto;
const notaDe = y => roll.yTop - Math.floor((y - roll.regla) / roll.alto);
const ajustar = b => Math.round(b / E.grilla) * E.grilla;
const abajo = b => Math.floor(b / E.grilla + 1e-6) * E.grilla;

function iniciarRoll() {
  roll.cv = $('roll'); roll.g = roll.cv.getContext('2d');
  const ro = new ResizeObserver(() => {
    roll.dpr = window.devicePixelRatio || 1;
    roll.w = roll.cv.clientWidth; roll.h = roll.cv.clientHeight;
    roll.cv.width = roll.w * roll.dpr; roll.cv.height = roll.h * roll.dpr;
  });
  ro.observe(roll.cv);
  const cv = roll.cv;
  cv.addEventListener('pointerdown', rollDown);
  cv.addEventListener('pointermove', rollMove);
  cv.addEventListener('pointerup', rollUp);
  cv.addEventListener('pointercancel', rollUp);
  cv.addEventListener('dblclick', rollDoble);
  cv.addEventListener('wheel', ev => {
    ev.preventDefault();
    if (ev.ctrlKey || ev.metaKey) {
      const bx = beatDe(ev.offsetX);
      roll.ppb = clamp(roll.ppb * (ev.deltaY < 0 ? 1.15 : 1 / 1.15), 6, 400);
      roll.x0 = Math.max(0, bx - (ev.offsetX - roll.teclas) / roll.ppb);
    } else if (ev.shiftKey || Math.abs(ev.deltaX) > Math.abs(ev.deltaY)) {
      roll.x0 = Math.max(0, roll.x0 + (ev.deltaX || ev.deltaY) / roll.ppb);
    } else {
      roll.yTop = clamp(roll.yTop - Math.sign(ev.deltaY) * 3, 20, 127);
    }
  }, { passive: false });
  cv.addEventListener('contextmenu', ev => ev.preventDefault());
}

function notaEn(x, y) {
  const p = pistaSel(), n = notaDe(y), b = beatDe(x);
  for (let i = p.notas.length - 1; i >= 0; i--) {
    const o = p.notas[i];
    if (o.nota === n && b >= o.ini && b <= o.ini + o.dur) return o;
  }
  return null;
}

function rollDown(ev) {
  if (!ctx) return;
  const x = ev.offsetX, y = ev.offsetY;
  roll.cv.setPointerCapture(ev.pointerId);
  if (y < roll.regla) {
    if (ev.shiftKey) { roll.arr = { tipo: 'loop', b0: Math.max(0, Math.round(beatDe(x))) }; }
    else { irA(Math.max(0, abajo(beatDe(x)))); roll.arr = { tipo: 'ubicar' }; }
    return;
  }
  if (x < roll.teclas) {
    const n = notaDe(y);
    roll.arr = { tipo: 'audicion', nota: n };
    tocarPrevia(n, true);
    return;
  }
  const o = notaEn(x, y);
  if (o) {
    if (ev.shiftKey) { roll.seleccion.has(o) ? roll.seleccion.delete(o) : roll.seleccion.add(o); }
    else if (!roll.seleccion.has(o)) { roll.seleccion.clear(); roll.seleccion.add(o); }
    const orig = new Map([...roll.seleccion].map(n => [n, { ini: n.ini, dur: n.dur, nota: n.nota, vel: n.vel }]));
    let tipo = 'mover';
    if (ev.altKey) tipo = 'vel';
    else if (xDe(o.ini + o.dur) - x < 7) tipo = 'largo';
    roll.arr = { tipo, x0: x, y0: y, b0: beatDe(x), n0: notaDe(y), orig, cambio: false, ref: o, ultimaNota: tipo === 'vel' ? null : o.nota };
    if (tipo !== 'vel') tocarPrevia(o.nota, true, o.vel / 127);
  } else {
    if (!ev.shiftKey) roll.seleccion.clear();
    roll.arr = { tipo: 'caja', x0: x, y0: y, x1: x, y1: y };
  }
}

function rollMove(ev) {
  const x = ev.offsetX, y = ev.offsetY, a = roll.arr;
  if (!a) {
    // cursor
    if (y > roll.regla && x > roll.teclas && ctx) {
      const o = notaEn(x, y);
      roll.cv.style.cursor = o ? (xDe(o.ini + o.dur) - x < 7 ? 'ew-resize' : 'grab') : 'crosshair';
    } else roll.cv.style.cursor = 'pointer';
    return;
  }
  if (a.tipo === 'loop') {
    const b1 = Math.max(0, Math.round(beatDe(x)));
    E.loopIni = Math.min(a.b0, b1); E.loopFin = Math.max(a.b0, b1, E.loopIni + 1);
    E.loop = true; $('chkLoop').checked = true; refrescarLoopUI();
    return;
  }
  if (a.tipo === 'audicion') {
    const n = notaDe(y);
    if (n !== a.nota) { tocarPrevia(a.nota, false); a.nota = n; tocarPrevia(n, true); }
    return;
  }
  if (a.tipo === 'caja') {
    a.x1 = x; a.y1 = y;
    const bA = beatDe(Math.min(a.x0, x)), bB = beatDe(Math.max(a.x0, x));
    const nA = notaDe(Math.max(a.y0, y)), nB = notaDe(Math.min(a.y0, y));
    if (!ev.shiftKey) roll.seleccion.clear();
    for (const o of pistaSel().notas) if (o.nota >= nA && o.nota <= nB && o.ini < bB && o.ini + o.dur > bA) roll.seleccion.add(o);
    return;
  }
  if (!a.cambio) { instantanea(); a.cambio = true; }
  if (a.tipo === 'mover') {
    let db = Math.round((beatDe(x) - a.b0) / E.grilla) * E.grilla;
    const dn = notaDe(y) - a.n0;
    const minIni = Math.min(...[...a.orig.values()].map(o => o.ini));
    if (minIni + db < 0) db = -minIni;
    let sonar = null;
    for (const [n, o] of a.orig) {
      n.ini = o.ini + db; n.nota = clamp(o.nota + dn, 0, 127);
      if (n === a.ref) sonar = n.nota;
    }
    if (sonar !== null && sonar !== a.ultimaNota) { if (a.ultimaNota != null) tocarPrevia(a.ultimaNota, false); tocarPrevia(sonar, true); a.ultimaNota = sonar; }
  } else if (a.tipo === 'largo') {
    const db = Math.round((beatDe(x) - a.b0) / E.grilla) * E.grilla;
    for (const [n, o] of a.orig) n.dur = Math.max(E.grilla / 2, o.dur + db);
    roll.ultimoLargo = a.ref.dur;
  } else if (a.tipo === 'vel') {
    const dv = Math.round((a.y0 - y) * 0.8);
    for (const [n, o] of a.orig) n.vel = clamp(o.vel + dv, 1, 127);
  }
}

function rollUp() {
  const a = roll.arr;
  roll.arr = null;
  if (!a) return;
  if (a.tipo === 'audicion') tocarPrevia(a.nota, false);
  if (a.tipo === 'mover' || a.tipo === 'largo') { tocarPrevia(a.ultimaNota ?? a.ref.nota, false); tocarPrevia(a.ref.nota, false); }
  if (a.cambio) { pistaSel().notas.sort((x, y) => x.ini - y.ini); guardar(); renderPistasSuave(); }
  if (a.tipo === 'loop') guardar();
}

function rollDoble(ev) {
  const x = ev.offsetX, y = ev.offsetY;
  if (y < roll.regla || x < roll.teclas) return;
  const o = notaEn(x, y);
  instantanea();
  const p = pistaSel();
  if (o) { p.notas.splice(p.notas.indexOf(o), 1); roll.seleccion.delete(o); }
  else {
    const n = { nota: notaDe(y), vel: 100, ini: Math.max(0, abajo(beatDe(x))), dur: roll.ultimoLargo || E.grilla };
    p.notas.push(n); p.notas.sort((a, b) => a.ini - b.ini);
    roll.seleccion.clear(); roll.seleccion.add(n);
    sonarCorto(n.nota, 0.8);
  }
  guardar(); renderPistasSuave();
}

function sonarCorto(n, vel) {
  const p = pistaSel();
  if (p.salida !== 'interno') { midiOutNota(p, n, Math.round(vel * 127)); setTimeout(() => midiOutNota(p, n, 0), 200); }
  else sintDe(p)?.notaOn(n, vel).soltar(ctx.currentTime + 0.2);
}
const previas = new Set();
function tocarPrevia(n, on, vel = 0.8) {
  if (!ctx || n == null) return;
  const p = pistaSel(), s = sintDe(p);
  if (on) { if (previas.has(n)) return; previas.add(n); if (p.salida !== 'interno') midiOutNota(p, n, Math.round(vel * 127)); else s?.notaOn(n, vel); marcarTecla(n, true); }
  else if (previas.has(n)) { previas.delete(n); if (p.salida !== 'interno') midiOutNota(p, n, 0); else s?.notaOff(n); marcarTecla(n, false); }
}

function accionesTecladoRoll(ev) {
  const p = pistaSel(), sel = [...roll.seleccion];
  const mod = ev.ctrlKey || ev.metaKey;
  if ((ev.key === 'Delete' || ev.key === 'Backspace') && sel.length) {
    instantanea(); p.notas = p.notas.filter(n => !roll.seleccion.has(n)); roll.seleccion.clear(); guardar(); renderPistasSuave(); return true;
  }
  if (mod && ev.code === 'KeyA') { p.notas.forEach(n => roll.seleccion.add(n)); return true; }
  if (mod && ev.code === 'KeyC' && sel.length) {
    const m = Math.min(...sel.map(n => n.ini));
    roll.portapapeles = sel.map(n => ({ ...n, ini: n.ini - m })); aviso(`Copiadas ${sel.length} notas`); return true;
  }
  if (mod && ev.code === 'KeyX' && sel.length) {
    const m = Math.min(...sel.map(n => n.ini));
    roll.portapapeles = sel.map(n => ({ ...n, ini: n.ini - m }));
    instantanea(); p.notas = p.notas.filter(n => !roll.seleccion.has(n)); roll.seleccion.clear(); guardar(); return true;
  }
  if (mod && ev.code === 'KeyV' && roll.portapapeles.length) {
    instantanea();
    const base = ajustar(reproduciendo ? beatEn(ctx.currentTime) : posBeat);
    roll.seleccion.clear();
    for (const n of roll.portapapeles) { const c = { ...n, ini: n.ini + base }; p.notas.push(c); roll.seleccion.add(c); }
    p.notas.sort((a, b) => a.ini - b.ini); guardar(); aviso('Pegado en la posición actual'); return true;
  }
  if (mod && ev.code === 'KeyD' && sel.length) {
    instantanea();
    const m = Math.min(...sel.map(n => n.ini)), M = Math.max(...sel.map(n => n.ini + n.dur));
    const largo = Math.ceil((M - m) / E.compas - 1e-6) * E.compas || E.compas;
    roll.seleccion.clear();
    for (const n of sel) { const c = { ...n, ini: n.ini + largo }; p.notas.push(c); roll.seleccion.add(c); }
    p.notas.sort((a, b) => a.ini - b.ini); guardar(); aviso('Duplicado'); return true;
  }
  if (sel.length && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(ev.key)) {
    instantanea();
    for (const n of sel) {
      if (ev.key === 'ArrowUp') n.nota = clamp(n.nota + (ev.shiftKey ? 12 : 1), 0, 127);
      if (ev.key === 'ArrowDown') n.nota = clamp(n.nota - (ev.shiftKey ? 12 : 1), 0, 127);
      if (ev.key === 'ArrowLeft') n.ini = Math.max(0, n.ini - E.grilla);
      if (ev.key === 'ArrowRight') n.ini += E.grilla;
    }
    p.notas.sort((a, b) => a.ini - b.ini); guardar(); return true;
  }
  return false;
}

function dibujarRoll() {
  const { g, w, h, dpr } = roll;
  if (!g || !w) return;
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  g.fillStyle = '#101219'; g.fillRect(0, 0, w, h);
  const nBajo = notaDe(h) - 1;
  // filas
  for (let n = roll.yTop; n >= nBajo; n--) {
    const y = yDe(n);
    if (esNegra(n)) { g.fillStyle = '#0c0e13'; g.fillRect(roll.teclas, y, w, roll.alto); }
    if (n % 12 === 0) { g.fillStyle = '#262a35'; g.fillRect(roll.teclas, y + roll.alto - 1, w, 1); }
  }
  // grilla
  const bIzq = beatDe(roll.teclas), bDer = beatDe(w);
  const sub = E.grilla * roll.ppb > 7 ? E.grilla : (roll.ppb > 7 ? 1 : E.compas);
  for (let b = Math.floor(bIzq / sub) * sub; b <= bDer; b += sub) {
    const x = Math.round(xDe(b)) + 0.5;
    const esBeat = Math.abs(b - Math.round(b)) < 1e-6;
    const esCompas = esBeat && Math.round(b) % E.compas === 0;
    g.fillStyle = esCompas ? '#3a4050' : esBeat ? '#232733' : '#181b23';
    g.fillRect(x, roll.regla, 1, h);
  }
  // región de bucle
  if (E.loopFin > E.loopIni) {
    const xa = xDe(E.loopIni), xb = xDe(E.loopFin);
    if (E.loop) { g.fillStyle = 'rgba(79,209,197,.05)'; g.fillRect(xa, roll.regla, xb - xa, h); }
  }
  // notas de otras pistas
  const p = pistaSel();
  for (const o of E.pistas) {
    if (o === p || !audible(o)) continue;
    g.fillStyle = o.color + '33';
    for (const n of o.notas) {
      const x = xDe(n.ini), xf = xDe(n.ini + n.dur);
      if (xf < roll.teclas || x > w) continue;
      g.fillRect(x, yDe(n.nota) + 2, Math.max(2, xf - x), roll.alto - 4);
    }
  }
  // notas de la pista elegida
  for (const n of p.notas) {
    const x = xDe(n.ini), xf = xDe(n.ini + n.dur), y = yDe(n.nota);
    if (xf < roll.teclas || x > w || y < roll.regla - roll.alto || y > h) continue;
    const ww = Math.max(3, xf - x - 1);
    g.globalAlpha = 0.45 + 0.55 * n.vel / 127;
    g.fillStyle = p.color;
    g.fillRect(x, y + 1, ww, roll.alto - 2);
    g.globalAlpha = 1;
    if (roll.seleccion.has(n)) { g.strokeStyle = '#fff'; g.lineWidth = 1.5; g.strokeRect(x + 0.5, y + 1.5, ww - 1, roll.alto - 3); }
    else { g.fillStyle = 'rgba(0,0,0,.35)'; g.fillRect(x, y + 1, 2, roll.alto - 2); }
    if (roll.alto >= 12 && ww > 26) { g.fillStyle = 'rgba(0,0,0,.65)'; g.font = '9px JetBrains Mono, monospace'; g.fillText(nombreNota(n.nota), x + 4, y + roll.alto - 3); }
  }
  // notas grabándose
  if (grabando) {
    const bAhora = beatEn(ctx.currentTime);
    g.fillStyle = 'rgba(255,77,94,.8)';
    for (const n of abiertas.values()) {
      const x = xDe(n.ini), xf = xDe(Math.max(bAhora, n.ini + 0.05));
      g.fillRect(x, yDe(n.nota) + 1, Math.max(3, xf - x), roll.alto - 2);
    }
  }
  // caja de selección
  const a = roll.arr;
  if (a && a.tipo === 'caja') {
    g.strokeStyle = '#4fd1c5'; g.setLineDash([4, 3]); g.lineWidth = 1;
    g.strokeRect(Math.min(a.x0, a.x1) + .5, Math.min(a.y0, a.y1) + .5, Math.abs(a.x1 - a.x0), Math.abs(a.y1 - a.y0));
    g.setLineDash([]);
  }
  // regla
  g.fillStyle = '#171a22'; g.fillRect(0, 0, w, roll.regla);
  if (E.loopFin > E.loopIni) {
    g.fillStyle = E.loop ? 'rgba(79,209,197,.45)' : 'rgba(120,130,150,.18)';
    g.fillRect(xDe(E.loopIni), 2, xDe(E.loopFin) - xDe(E.loopIni), roll.regla - 6);
  }
  g.font = '10px JetBrains Mono, monospace';
  const pasoCompas = roll.ppb * E.compas < 30 ? 4 : 1;
  for (let c = Math.max(0, Math.floor(bIzq / E.compas)); c * E.compas <= bDer; c++) {
    if (c % pasoCompas) continue;
    const x = xDe(c * E.compas);
    g.fillStyle = '#5a6070'; g.fillRect(x, roll.regla - 8, 1, 8);
    g.fillStyle = '#aab0bd'; g.fillText(String(c + 1), x + 3, 13);
  }
  // teclado lateral
  for (let n = roll.yTop; n >= nBajo; n--) {
    const y = yDe(n);
    g.fillStyle = esNegra(n) ? '#1d1f25' : '#d9d4c8';
    g.fillRect(0, y, roll.teclas - 2, roll.alto - 1);
    if (n % 12 === 0) { g.fillStyle = '#4b4740'; g.font = '9px JetBrains Mono, monospace'; g.fillText(nombreNota(n), 4, y + roll.alto - 3); }
  }
  g.fillStyle = '#171a22'; g.fillRect(0, 0, roll.teclas, roll.regla);
  // cursor de reproducción
  const bCur = reproduciendo ? beatEn(ctx.currentTime) : posBeat;
  if (bCur >= 0) {
    const x = xDe(bCur);
    if (x >= roll.teclas) {
      g.fillStyle = grabando ? '#ff4d5e' : '#ffb347'; g.fillRect(x, 0, 1.5, h);
      g.beginPath(); g.moveTo(x - 5, 0); g.lineTo(x + 6, 0); g.lineTo(x + .5, 8); g.fill();
    }
    if (reproduciendo && $('chkSeguir').checked && !roll.arr) {
      const ancho = (w - roll.teclas) / roll.ppb;
      if (bCur > roll.x0 + ancho * 0.9 || bCur < roll.x0) roll.x0 = Math.max(0, bCur - ancho * 0.1);
    }
  }
}

// ============================================================
//  Teclado en pantalla y teclado de la compu
// ============================================================
let inicioTeclado = 36, octavaPC = 4, velPC = 100;
const MAPA_PC = { KeyA: 0, KeyW: 1, KeyS: 2, KeyE: 3, KeyD: 4, KeyF: 5, KeyT: 6, KeyG: 7, KeyY: 8, KeyH: 9, KeyU: 10, KeyJ: 11, KeyK: 12, KeyO: 13, KeyL: 14, KeyP: 15, Semicolon: 16, Quote: 17 };
const LETRAS_PC = { KeyA: 'A', KeyW: 'W', KeyS: 'S', KeyE: 'E', KeyD: 'D', KeyF: 'F', KeyT: 'T', KeyG: 'G', KeyY: 'Y', KeyH: 'H', KeyU: 'U', KeyJ: 'J', KeyK: 'K', KeyO: 'O', KeyL: 'L', KeyP: 'P', Semicolon: 'Ñ', Quote: '´' };
const teclasDom = new Map();
const contTeclas = new Map();

function construirTeclado() {
  const cont = $('teclado');
  cont.innerHTML = ''; teclasDom.clear();
  const fin = inicioTeclado + 61;
  const blancas = [];
  for (let n = inicioTeclado; n < fin; n++) if (!esNegra(n)) blancas.push(n);
  const anchoB = 100 / blancas.length;
  const pcBase = (octavaPC + 1) * 12;
  const pcDe = {}; for (const [c, o] of Object.entries(MAPA_PC)) pcDe[pcBase + o] = LETRAS_PC[c];
  let iB = 0;
  for (let n = inicioTeclado; n < fin; n++) {
    const d = document.createElement('div');
    d.dataset.nota = n;
    if (esNegra(n)) {
      d.className = 'tecla negra';
      d.style.left = (iB * anchoB - anchoB * 0.32) + '%';
      d.style.width = (anchoB * 0.64) + '%';
    } else {
      d.className = 'tecla';
      if (n % 12 === 0) d.innerHTML = `<span class="lbl">${nombreNota(n)}</span>`;
      iB++;
    }
    if (pcDe[n]) d.innerHTML += `<span class="pc">${pcDe[n]}</span>`;
    if (contTeclas.get(n) > 0) d.classList.add('on');
    cont.appendChild(d); teclasDom.set(n, d);
  }
  $('lblTeclado').textContent = `${nombreNota(inicioTeclado)} – ${nombreNota(fin - 1)}`;
  $('infoOct').textContent = 'Oct PC: ' + octavaPC;
}

function marcarTecla(n, on, t) {
  const hacer = () => {
    const c = Math.max(0, (contTeclas.get(n) || 0) + (on ? 1 : -1));
    contTeclas.set(n, c);
    teclasDom.get(n)?.classList.toggle('on', c > 0);
  };
  const ms = t && ctx ? (t - ctx.currentTime) * 1000 : 0;
  if (ms > 5) setTimeout(hacer, ms); else hacer();
}

function iniciarTecladoPantalla() {
  const cont = $('teclado');
  const activos = new Map(); // pointerId -> nota
  const notaEnPunto = (x, y) => { const el = document.elementFromPoint(x, y); return el?.classList.contains('tecla') ? el : el?.closest?.('.tecla'); };
  const velDe = (el, y) => { const r = el.getBoundingClientRect(); return clamp(0.3 + 0.7 * (y - r.top) / r.height, 0.1, 1); };
  cont.addEventListener('pointerdown', ev => {
    if (!ctx) return;
    ev.preventDefault();
    cont.setPointerCapture(ev.pointerId);
    const el = notaEnPunto(ev.clientX, ev.clientY); if (!el) return;
    const n = +el.dataset.nota;
    activos.set(ev.pointerId, n);
    entradaOn('p' + ev.pointerId, n, velDe(el, ev.clientY));
  });
  cont.addEventListener('pointermove', ev => {
    if (!activos.has(ev.pointerId)) return;
    const el = notaEnPunto(ev.clientX, ev.clientY); if (!el) return;
    const n = +el.dataset.nota;
    if (n !== activos.get(ev.pointerId)) {
      entradaOff('p' + ev.pointerId);
      activos.set(ev.pointerId, n);
      entradaOn('p' + ev.pointerId, n, velDe(el, ev.clientY));
    }
  });
  const fin = ev => { if (activos.has(ev.pointerId)) { entradaOff('p' + ev.pointerId); activos.delete(ev.pointerId); } };
  cont.addEventListener('pointerup', fin);
  cont.addEventListener('pointercancel', fin);
}

const escribiendo = () => { const a = document.activeElement; return a && (a.tagName === 'INPUT' && a.type !== 'checkbox' && a.type !== 'range' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT'); };
function iniciarTecladoPC() {
  window.addEventListener('keydown', ev => {
    if (!ctx || !$('dialogo').classList.contains('oculto')) return;
    if (escribiendo()) return;
    const mod = ev.ctrlKey || ev.metaKey;
    if (mod && ev.code === 'KeyZ') { ev.preventDefault(); ev.shiftKey ? rehacer() : deshacer(); return; }
    if (mod && ev.code === 'KeyY') { ev.preventDefault(); rehacer(); return; }
    if (accionesTecladoRoll(ev)) { ev.preventDefault(); return; }
    if (mod || ev.altKey) return;
    if (ev.repeat) { if (MAPA_PC[ev.code] !== undefined || ev.code === 'Space') ev.preventDefault(); return; }
    if (ev.code === 'Space') { ev.preventDefault(); reproduciendo ? parar(false) : play(false); return; }
    if (ev.code === 'KeyR') { reproduciendo && grabando ? parar(false) : play(true); return; }
    if (ev.code === 'Home') { irA(0); return; }
    if (ev.code === 'KeyZ') { octavaPC = Math.max(0, octavaPC - 1); construirTeclado(); return; }
    if (ev.code === 'KeyX') { octavaPC = Math.min(8, octavaPC + 1); construirTeclado(); return; }
    if (ev.code === 'KeyC') { velPC = Math.max(10, velPC - 15); $('infoVel').textContent = 'Vel PC: ' + velPC; return; }
    if (ev.code === 'KeyV') { velPC = Math.min(127, velPC + 15); $('infoVel').textContent = 'Vel PC: ' + velPC; return; }
    if (ev.code === 'Tab') return;
    const off = MAPA_PC[ev.code];
    if (off !== undefined) { ev.preventDefault(); entradaOn('k' + ev.code, (octavaPC + 1) * 12 + off, velPC / 127); }
  });
  window.addEventListener('keyup', ev => {
    if (MAPA_PC[ev.code] !== undefined) entradaOff('k' + ev.code);
  });
  window.addEventListener('blur', () => { for (const id of [...fisicas.keys()]) if (id.startsWith('k')) entradaOff(id); });
}

// ============================================================
//  Osciloscopio y cuadro de animación
// ============================================================
let modoScope = 'onda';
const bufScope = new Uint8Array(2048);
function dibujarScope() {
  const cv = $('osciloscopio'), g = cv.getContext('2d');
  const dpr = window.devicePixelRatio || 1;
  const W = Math.round(cv.clientWidth * dpr), H = Math.round(cv.clientHeight * dpr);
  if (cv.width !== W) cv.width = W;
  if (cv.height !== H) cv.height = H;
  g.fillStyle = '#08090c'; g.fillRect(0, 0, W, H);
  g.strokeStyle = '#1a1d24'; g.beginPath(); g.moveTo(0, H / 2); g.lineTo(W, H / 2); g.stroke();
  if (!analizador) return;
  if (modoScope === 'onda') {
    analizador.getByteTimeDomainData(bufScope);
    let ini = 0;
    for (let i = 1; i < 1024; i++) if (bufScope[i - 1] < 128 && bufScope[i] >= 128) { ini = i; break; }
    g.strokeStyle = '#ffb347'; g.lineWidth = 2 * (window.devicePixelRatio || 1);
    g.shadowColor = '#ffb347'; g.shadowBlur = 8;
    g.beginPath();
    const N = 1024;
    for (let i = 0; i < N; i++) { const x = i / N * W, y = (bufScope[ini + i] / 255) * H; i ? g.lineTo(x, y) : g.moveTo(x, y); }
    g.stroke(); g.shadowBlur = 0;
  } else {
    analizador.getByteFrequencyData(bufScope);
    const N = analizador.frequencyBinCount;
    const barras = 90;
    for (let i = 0; i < barras; i++) {
      const f0 = Math.floor(Math.pow(N, i / barras)), f1 = Math.max(f0 + 1, Math.floor(Math.pow(N, (i + 1) / barras)));
      let m = 0; for (let j = f0; j < f1 && j < N; j++) m = Math.max(m, bufScope[j]);
      const hh = m / 255 * H;
      g.fillStyle = `hsl(${30 + i * 1.6}, 90%, ${45 + m / 12}%)`;
      g.fillRect(i * W / barras, H - hh, W / barras - 1, hh);
    }
  }
}

function formatoPos(b) {
  if (b < 0) return '  - ' + Math.ceil(-b / E.compas) + ' -  ';
  const c = Math.floor(b / E.compas) + 1, t = Math.floor(b % E.compas) + 1, tick = Math.floor((b % 1) * 960);
  return `${String(c).padStart(3, '0')} : ${t} : ${String(tick).padStart(3, '0')}`;
}

function cuadro() {
  dibujarRoll();
  dibujarScope();
  $('posicion').textContent = formatoPos(reproduciendo ? beatEn(ctx.currentTime) : posBeat);
  requestAnimationFrame(cuadro);
}

// ============================================================
//  Archivos: MIDI, presets, proyecto, audio
// ============================================================
function exportarMid() {
  const conNotas = E.pistas.filter(p => p.notas.length);
  if (!conNotas.length) return aviso('Todavía no grabaste nada');
  const datos = exportarMIDI(conNotas.map(p => ({ nombre: p.nombre, notas: p.notas, ccs: p.ccs, bends: p.bends, prog: p.params.motor === 'gm' ? p.params.gmProg : null })), E.bpm, E.compas);
  const fecha = new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-');
  descargar(`sint-${fecha}.mid`, datos, 'audio/midi');
  aviso('Archivo MIDI descargado ✓');
}

async function importarMid(file) {
  try {
    const buf = await file.arrayBuffer();
    const r = importarMIDI(buf);
    if (!r.pistas.length) return aviso('El archivo no tiene notas');
    const modo = await dialogo('Abrir MIDI', `<p>«${file.name}»: ${r.pistas.length} pista(s)${r.bpm ? `, ${r.bpm} BPM` : ''}.</p>`,
      [['Cancelar', null], ['Agregar a lo actual', 'agregar'], ['Reemplazar todo', 'reemplazar', 'acento']]);
    if (!modo) return;
    instantanea();
    if (modo === 'reemplazar') {
      for (const [, x] of sints) x.s.destruir();
      sints.clear(); E.pistas = [];
      if (r.bpm) setBpm(r.bpm);
    }
    r.pistas.forEach(t => {
      // el archivo dice qué instrumento General MIDI usa cada canal (si no dice nada, es piano)
      if (t.canal === 9) nuevaPista({ nombre: t.nombre, preset: 'Percusión sintética', notas: t.notas, ccs: t.ccs, bends: t.bends });
      else {
        const prog = t.prog ?? 0;
        nuevaPista({ nombre: t.nombre, preset: nombreGM(prog), params: presetGM(prog), notas: t.notas, ccs: t.ccs, bends: t.bends });
      }
    });
    E.sel = modo === 'reemplazar' ? 0 : E.pistas.length - r.pistas.length;
    renderPistas(); refrescarPanel(); refrescarSelectPreset(); guardar();
    aviso('MIDI importado ✓');
  } catch (e) { aviso('No se pudo leer: ' + e.message); }
}

async function menuProyecto() {
  const op = await dialogo('Proyecto', '<p>El proyecto se guarda solo en este navegador. También podés bajarlo como archivo (incluye las notas y los sonidos de cada pista).</p>',
    [['Cerrar', null], ['Proyecto nuevo', 'nuevo', 'peligro'], ['Abrir archivo…', 'abrir'], ['Descargar proyecto', 'bajar', 'acento']]);
  if (op === 'bajar') { descargar('sint-proyecto.json', JSON.stringify(proyectoActual()), 'application/json'); }
  else if (op === 'abrir') $('archivoProyecto').click();
  else if (op === 'nuevo') {
    const ok = await dialogo('¿Proyecto nuevo?', '<p>Se borran todas las pistas (podés deshacer con Ctrl+Z).</p>', [['Cancelar', false], ['Sí, empezar de cero', true, 'peligro']]);
    if (ok) { instantanea(); abrirProyecto({ bpm: E.bpm, pistas: [{ nombre: 'Pista 1' }] }); posBeat = 0; guardar(); }
  }
}

let grabadorAudio = null, trozos = [];
function alternarAudio() {
  if (!ctx) return;
  if (grabadorAudio) { grabadorAudio.stop(); return; }
  if (!window.MediaRecorder) return aviso('Este navegador no permite grabar audio');
  const tipos = ['audio/webm;codecs=opus', 'audio/webm', 'audio/ogg;codecs=opus', 'audio/mp4'];
  const tipo = tipos.find(t => MediaRecorder.isTypeSupported(t)) || '';
  grabadorAudio = new MediaRecorder(destinoGrab.stream, tipo ? { mimeType: tipo, audioBitsPerSecond: 256000 } : undefined);
  trozos = [];
  grabadorAudio.ondataavailable = e => e.data.size && trozos.push(e.data);
  grabadorAudio.onstop = () => {
    const ext = (grabadorAudio.mimeType || '').includes('ogg') ? 'ogg' : (grabadorAudio.mimeType || '').includes('mp4') ? 'm4a' : 'webm';
    descargar(`sint-audio.${ext}`, new Blob(trozos, { type: grabadorAudio.mimeType }));
    grabadorAudio = null;
    $('btnAudio').classList.remove('activo'); $('btnAudio').textContent = '🎙 Grabar audio';
    aviso('Audio descargado ✓');
  };
  grabadorAudio.start();
  $('btnAudio').classList.add('activo'); $('btnAudio').textContent = '■ Parar audio';
}

function panico() {
  if (!ctx) return;
  fisicas.clear(); arp.tenidas = []; arp.t = null;
  cola = cola.filter(c => c.rep);
  for (const p of E.pistas) {
    sintDe(p)?.todasOff(true);
    if (p.salida !== 'interno') { midiOutEnviar(p, [0xb0, 123, 0]); midiOutEnviar(p, [0xb0, 120, 0]); }
  }
  abiertas.clear();
  contTeclas.clear(); teclasDom.forEach(d => d.classList.remove('on'));
  $('btnPedal').classList.remove('activo');
  aviso('Todas las notas cortadas');
}

function refrescarLoopUI() {
  $('numLoopIni').value = Math.round(E.loopIni / E.compas * 100) / 100 + 1;
  $('numLoopFin').value = Math.round(E.loopFin / E.compas * 100) / 100 + 1;
}

// ============================================================
//  Conexión de controles
// ============================================================
function conectarControles() {
  $('btnEncender').onclick = async () => {
    iniciarAudio();
    await ctx.resume();
    $('portada').classList.add('oculta');
    iniciarMidi();
  };
  $('btnPlay').onclick = () => reproduciendo && !grabando ? parar(false) : play(false);
  $('btnStop').onclick = () => parar(true);
  $('btnRec').onclick = () => grabando ? parar(false) : play(true);
  $('btnInicio').onclick = () => irA(0);
  $('numBpm').onchange = e => setBpm(e.target.value);
  let taps = [];
  $('btnTap').onclick = () => {
    const ahora = performance.now();
    if (taps.length && ahora - taps[taps.length - 1] > 2000) taps = [];
    taps.push(ahora); if (taps.length > 6) taps.shift();
    if (taps.length >= 3) { const m = (taps[taps.length - 1] - taps[0]) / (taps.length - 1); setBpm(Math.round(60000 / m)); }
  };
  $('selCompas').onchange = e => { E.compas = +e.target.value; refrescarLoopUI(); guardar(); };
  $('chkMetro').onchange = e => E.metro = e.target.checked;
  $('selCuenta').onchange = e => E.cuenta = +e.target.value;
  $('chkLoop').onchange = e => { E.loop = e.target.checked; guardar(); };
  $('numLoopIni').onchange = e => { E.loopIni = Math.max(0, (+e.target.value - 1) * E.compas); if (E.loopFin <= E.loopIni) E.loopFin = E.loopIni + E.compas; refrescarLoopUI(); guardar(); };
  $('numLoopFin').onchange = e => { E.loopFin = Math.max(E.loopIni + 1, (+e.target.value - 1) * E.compas); refrescarLoopUI(); guardar(); };
  $('chkSobre').onchange = e => E.sobre = e.target.checked;
  $('chkCuantAuto').onchange = e => E.cuantAuto = e.target.checked;
  $('selGrilla').onchange = e => { E.grilla = +e.target.value; roll.ultimoLargo = E.grilla; };
  $('numFuerza').onchange = e => E.fuerza = clamp(+e.target.value, 0, 100);
  $('btnCuant').onclick = cuantizar;
  $('btnDeshacer').onclick = deshacer;
  $('btnRehacer').onclick = rehacer;
  $('btnExpMidi').onclick = exportarMid;
  $('btnImpMidi').onclick = () => $('archivoMidi').click();
  $('archivoMidi').onchange = e => { const f = e.target.files[0]; if (f) importarMid(f); e.target.value = ''; };
  $('btnProyecto').onclick = menuProyecto;
  $('archivoProyecto').onchange = async e => {
    const f = e.target.files[0]; e.target.value = ''; if (!f) return;
    try { const pr = JSON.parse(await f.text()); if (pr.app !== 'SINT') throw new Error('no es un proyecto de SINT'); instantanea(); abrirProyecto(pr); guardar(); aviso('Proyecto abierto ✓'); }
    catch (err) { aviso('No se pudo abrir: ' + err.message); }
  };
  $('btnAudio').onclick = alternarAudio;
  $('btnPanico').onclick = panico;
  $('btnNuevaPista').onclick = () => {
    if (E.pistas.length >= 16) return aviso('Máximo 16 pistas');
    instantanea();
    const sonidos = ['033 Bajo eléctrico (dedos)', '049 Orquesta de cuerdas 1', 'Piano eléctrico Rhodes', '025 Guitarra criolla (nylon)', 'Pad cálido', 'Bajo Moog'];
    nuevaPista({ preset: sonidos[(E.pistas.length - 1) % sonidos.length] });
    E.sel = E.pistas.length - 1;
    renderPistas(); refrescarPanel(); refrescarSelectPreset(); guardar();
  };
  $('btnBorrarPista').onclick = async () => {
    const p = pistaSel();
    if (!p.notas.length) return;
    const ok = await dialogo('¿Vaciar pista?', `<p>Se borran las ${p.notas.length} notas de «${p.nombre}» (Ctrl+Z para deshacer).</p>`, [['Cancelar', false], ['Vaciar', true, 'peligro']]);
    if (!ok) return;
    instantanea(); p.notas = []; p.ccs = []; p.bends = []; roll.seleccion.clear(); guardar(); renderPistas();
  };
  $('btnZoomMas').onclick = () => roll.ppb = clamp(roll.ppb * 1.3, 6, 400);
  $('btnZoomMenos').onclick = () => roll.ppb = clamp(roll.ppb / 1.3, 6, 400);

  // MIDI
  $('selEntrada').onchange = e => entradaElegida = e.target.value;
  const sc = $('selCanal');
  for (let i = 0; i < 16; i++) sc.innerHTML += `<option value="${i}">${i + 1}</option>`;
  sc.onchange = e => canalElegido = e.target.value;
  $('selCurva').onchange = e => { curvaVel = e.target.value; localStorage.setItem('sint.curva', curvaVel); };
  curvaVel = localStorage.getItem('sint.curva') || 'lineal'; $('selCurva').value = curvaVel;
  $('numTransp').onchange = e => { soltarTodoEnVivo(); transponer = clamp(+e.target.value | 0, -36, 36); };
  $('btnLearn').onclick = alternarLearn;

  // presets
  $('selPreset').onchange = e => { const v = e.target.value; if (v === 'actual') return; cargarPreset(v[0], v.slice(2)); };
  eventosMuestras.addEventListener('carga', e => {
    const d = e.detail;
    if (d.estado === 'cargando') aviso(`Cargando ${d.nombre}…`);
    else if (d.estado === 'listo') aviso(`${d.nombre} listo ✓`);
    else aviso(`No se pudo bajar «${d.nombre}» (¿sin internet?). Suena un tono de reemplazo.`);
  });
  $('btnPresetAnt').onclick = () => presetPorIndice(indicePresetActual() - 1);
  $('btnPresetSig').onclick = () => presetPorIndice(indicePresetActual() + 1);
  $('btnGuardarPreset').onclick = async () => {
    const p = pistaSel();
    let nombre = await preguntar('Nombre del sonido', p.preset.replace(/ \*$/, '').replace(/^🎲 /, ''));
    if (!nombre) return;
    nombre = nombre.trim();
    if (PRESETS[nombre] || PRESETS_PIANO[nombre] || GM_NOMBRES.includes(nombre)) nombre += ' (mío)';
    presetsUsuario[nombre] = { ...p.params };
    localStorage.setItem('sint.presets', JSON.stringify(presetsUsuario));
    p.preset = nombre;
    refrescarSelectPreset(); renderPistas(); guardar();
    aviso('Sonido guardado ✓');
  };
  $('btnBorrarPreset').onclick = async () => {
    const base = pistaSel().preset.replace(/ \*$/, '');
    if (!presetsUsuario[base]) return aviso('Solo se pueden borrar tus sonidos');
    const ok = await dialogo('¿Borrar sonido?', `<p>«${base}»</p>`, [['Cancelar', false], ['Borrar', true, 'peligro']]);
    if (!ok) return;
    delete presetsUsuario[base];
    localStorage.setItem('sint.presets', JSON.stringify(presetsUsuario));
    pistaSel().preset = base + ' *';
    refrescarSelectPreset(); renderPistas();
  };
  $('btnAleatorio').onclick = () => aplicarSonido('🎲 Aleatorio', presetAleatorio());
  $('btnExpPresets').onclick = () => {
    if (!Object.keys(presetsUsuario).length) return aviso('Todavía no guardaste sonidos propios');
    descargar('sint-mis-sonidos.json', JSON.stringify({ app: 'SINT', presets: presetsUsuario }, null, 1), 'application/json');
  };
  $('btnImpPresets').onclick = () => $('archivoPresets').click();
  $('archivoPresets').onchange = async e => {
    const f = e.target.files[0]; e.target.value = ''; if (!f) return;
    try {
      const d = JSON.parse(await f.text());
      const nuevos = d.presets || d;
      Object.assign(presetsUsuario, nuevos);
      localStorage.setItem('sint.presets', JSON.stringify(presetsUsuario));
      refrescarSelectPreset(); aviso(`${Object.keys(nuevos).length} sonidos importados ✓`);
    } catch (err) { aviso('Archivo inválido'); }
  };

  // arpegiador
  $('arpOn').onchange = e => {
    soltarTodoEnVivo();
    arp.on = e.target.checked; arp.tenidas = []; arp.t = null; arp.abajo = 0;
  };
  $('arpLatch').onchange = e => { arp.latch = e.target.checked; if (!arp.latch && arp.abajo === 0) { arp.tenidas = []; arp.t = null; } };
  $('arpModo').onchange = e => arp.modo = e.target.value;
  $('arpOct').onchange = e => arp.oct = +e.target.value;
  $('arpDiv').onchange = e => arp.div = +e.target.value;
  $('arpGate').oninput = e => arp.gate = +e.target.value;
  $('arpSwing').oninput = e => arp.swing = +e.target.value;

  // acordes / escala
  $('selAcorde').onchange = e => { soltarTodoEnVivo(); acorde = e.target.value ? e.target.value.split(',').map(Number) : null; };
  $('selEscala').onchange = e => { soltarTodoEnVivo(); escala = e.target.value ? e.target.value.split(',').map(Number) : null; };
  const st = $('selTonica');
  st.innerHTML = NOMBRES.map((n, i) => `<option value="${i}">${n}</option>`).join('');
  st.onchange = e => { soltarTodoEnVivo(); tonica = +e.target.value; };

  // ruedas y pedal
  const rb = $('ruedaBend');
  rb.oninput = () => bendVivo(+rb.value);
  const volverBend = () => { rb.value = 0; bendVivo(0); };
  rb.addEventListener('pointerup', volverBend);
  rb.addEventListener('touchend', volverBend);
  $('ruedaMod').oninput = e => modVivo(+e.target.value);
  $('btnPedal').onpointerdown = () => pedalVivo(!$('btnPedal').classList.contains('activo'));

  $('osciloscopio').onclick = () => modoScope = modoScope === 'onda' ? 'espectro' : 'onda';
  $('btnTecOctMenos').onclick = () => { inicioTeclado = Math.max(0, inicioTeclado - 12); construirTeclado(); };
  $('btnTecOctMas').onclick = () => { inicioTeclado = Math.min(60, inicioTeclado + 12); construirTeclado(); };
}

// ============================================================
//  Arranque
// ============================================================
function arrancar() {
  // que Espacio/teclas no activen el último botón o casilla tocados
  document.addEventListener('click', e => { const b = e.target.closest('button'); if (b) b.blur(); });
  document.addEventListener('change', e => { if (e.target.type === 'checkbox' || e.target.type === 'range' || e.target.tagName === 'SELECT') e.target.blur(); });
  construirPanel();
  conectarControles();
  iniciarRoll();
  construirTeclado();
  iniciarTecladoPantalla();
  iniciarTecladoPC();
  let pr = null;
  try { pr = JSON.parse(localStorage.getItem('sint.proyecto') || 'null'); } catch (e) { }
  if (pr && pr.pistas?.length) abrirProyecto(pr);
  else { nuevaPista({ nombre: 'Pista 1', preset: PRESET_INICIAL }); renderPistas(); refrescarPanel(); refrescarSelectPreset(); refrescarLoopUI(); }
  roll.yTop = 84;
}
arrancar();
