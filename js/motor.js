// ============================================================
//  SINT — Motor de sonido (Web Audio API)
//  Sintetizador sustractivo polifónico con FM, unísono,
//  filtro 12/24 dB, dos envolventes, LFO y efectos propios.
// ============================================================

export const MAX_VOCES = 24;

export const ONDAS = [
  ['sawtooth', 'Sierra'], ['square', 'Cuadrada'], ['triangle', 'Triángulo'], ['sine', 'Seno'],
  ['pulso', 'Pulso 25%'], ['pulsoFino', 'Pulso 10%'], ['organo', 'Órgano'], ['voz', 'Vocal'],
  ['hueco', 'Hueca'], ['brillo', 'Brillante']
];

export const PARAMS_DEF = {
  // Oscilador 1
  o1Onda: 'sawtooth', o1Oct: 0, o1Semi: 0, o1Fino: 0, o1Nivel: 0.7,
  o1Voces: 1, o1Detune: 18, o1Ancho: 0.7,
  // Oscilador 2
  o2Onda: 'square', o2Oct: 0, o2Semi: 0, o2Fino: 7, o2Nivel: 0.35, o2Voces: 1,
  fm: 0, sync: 0,
  // Sub y ruido
  subNivel: 0, subOnda: 'sine', ruido: 0,
  // Filtro
  filtroTipo: 'lowpass', pendiente: 12, corte: 3000, reso: 1.5,
  envFiltro: 0.35, segTecla: 0.4, velFiltro: 0.3,
  fA: 0.005, fD: 0.35, fS: 0.3, fR: 0.4,
  // Amplificador
  aA: 0.005, aD: 0.3, aS: 0.75, aR: 0.35, velAmp: 0.7,
  // LFO
  lfoOnda: 'sine', lfoVel: 5, lfoTono: 0, lfoFiltro: 0, lfoAmp: 0, lfoPan: 0,
  modDestino: 'vibrato', modCantidad: 0.6,
  // Modo
  modo: 'poli', glide: 0, rangoBend: 2,
  // Efectos
  dist: 0, coro: 0, coroVel: 0.6, coroProf: 0.5,
  eco: 0, ecoTiempo: '1/8.', ecoRealim: 0.35, ecoTono: 5000,
  reverb: 0.15, revTam: 2.2,
  eqGraves: 0, eqAgudos: 0,
  volumen: 0.75, paneo: 0
};

// ---------- utilidades ----------
export const mtof = n => 440 * Math.pow(2, (n - 69) / 12);
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

const cacheOndas = new WeakMap();
function ondaPersonal(ctx, nombre) {
  let m = cacheOndas.get(ctx);
  if (!m) { m = {}; cacheOndas.set(ctx, m); }
  if (m[nombre]) return m[nombre];
  const N = 64, re = new Float32Array(N), im = new Float32Array(N);
  const pulso = d => { for (let n = 1; n < N; n++) re[n] = (2 / (n * Math.PI)) * Math.sin(n * Math.PI * d); };
  switch (nombre) {
    case 'pulso': pulso(0.25); break;
    case 'pulsoFino': pulso(0.1); break;
    case 'organo': [[1, 1], [2, 0.8], [3, 0.6], [4, 0.5], [6, 0.3], [8, 0.35], [10, 0.1], [12, 0.15], [16, 0.1]].forEach(([h, a]) => im[h] = a); break;
    case 'voz': for (let n = 1; n < N; n++) { const f = n * 220; im[n] = (Math.exp(-((f - 700) ** 2) / 60000) + 0.6 * Math.exp(-((f - 1200) ** 2) / 90000) + 0.3 * Math.exp(-((f - 2600) ** 2) / 200000) + 0.25 / n); } break;
    case 'hueco': for (let n = 1; n < N; n += 2) im[n] = 1 / (n * n) * (n % 4 === 1 ? 1 : -1) + 0.3 / n; break;
    case 'brillo': for (let n = 1; n < N; n++) im[n] = 1 / Math.sqrt(n); break;
  }
  const w = ctx.createPeriodicWave(re, im);
  m[nombre] = w;
  return w;
}
function ponerOnda(ctx, osc, tipo) {
  if (['sine', 'square', 'sawtooth', 'triangle'].includes(tipo)) osc.type = tipo;
  else osc.setPeriodicWave(ondaPersonal(ctx, tipo));
}

const cacheRuido = new WeakMap();
function bufferRuido(ctx) {
  if (cacheRuido.has(ctx)) return cacheRuido.get(ctx);
  const b = ctx.createBuffer(2, ctx.sampleRate * 2, ctx.sampleRate);
  for (let c = 0; c < 2; c++) { const d = b.getChannelData(c); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1; }
  cacheRuido.set(ctx, b);
  return b;
}

// Valor de una envolvente ADSR en el instante t (para soltar sin saltos)
function valorADSR(t, t0, A, D, S) {
  const dt = t - t0;
  if (dt <= 0) return 0;
  if (dt < A) return dt / A;
  const tau = Math.max(D / 3, 0.001);
  return S + (1 - S) * Math.exp(-(dt - A) / tau);
}

export function divisionASegundos(div, bpm) {
  const negra = 60 / bpm;
  const tabla = { '1/1': 4, '1/2': 2, '1/2.': 3, '1/4': 1, '1/4.': 1.5, '1/4T': 2 / 3, '1/8': 0.5, '1/8.': 0.75, '1/8T': 1 / 3, '1/16': 0.25, '1/16.': 0.375, '1/16T': 1 / 6, '1/32': 0.125 };
  return (tabla[div] ?? 0.5) * negra;
}

// ============================================================
//  Voz
// ============================================================
class Voz {
  constructor(s, nota, vel, t, freqDesde) {
    const ctx = s.ctx, p = s.p;
    this.s = s; this.nota = nota; this.vel = vel; this.t0 = t;
    this.soltada = false; this.sostenida = false; this.oscs = []; this.fuentes = [];
    const f = mtof(nota);

    // Amplificador
    this.vca = ctx.createGain();
    this.vca.gain.value = 0;
    this.vca.connect(s.busVoces);

    // Filtros
    this.f1 = ctx.createBiquadFilter();
    this.f1.type = p.filtroTipo;
    this.f2 = null;
    const corte = this.corteBase();
    this.f1.frequency.value = corte;
    if (p.pendiente === 24) {
      this.f2 = ctx.createBiquadFilter();
      this.f2.type = p.filtroTipo;
      this.f2.frequency.value = corte;
      this.f1.Q.value = p.reso * 0.7; this.f2.Q.value = p.reso * 0.7;
      this.f1.connect(this.f2); this.f2.connect(this.vca);
      s.lfoFiltroG.connect(this.f2.detune);
    } else {
      this.f1.Q.value = p.reso;
      this.f1.connect(this.vca);
    }
    s.lfoFiltroG.connect(this.f1.detune);

    this.mezcla = ctx.createGain();
    this.mezcla.gain.value = 0.5;
    this.mezcla.connect(this.f1);

    // --- Oscilador 2 (se crea primero porque puede modular al 1) ---
    this.g2 = ctx.createGain();
    this.g2.gain.value = p.o2Nivel;
    this.g2.connect(this.mezcla);
    const det2 = p.o2Oct * 1200 + p.o2Semi * 100 + p.o2Fino;
    this.osc2 = [];
    const n2 = Math.max(1, p.o2Voces | 0);
    for (let i = 0; i < n2; i++) {
      const o = ctx.createOscillator();
      ponerOnda(ctx, o, p.o2Onda);
      const sp = n2 > 1 ? (i / (n2 - 1) - 0.5) * 2 * p.o1Detune : 0;
      o.detune.value = det2 + sp;
      const gg = ctx.createGain(); gg.gain.value = 1 / Math.sqrt(n2);
      o.connect(gg); gg.connect(this.g2);
      this.osc2.push(o); this.oscs.push(o);
    }
    // FM: osc2 -> frecuencia del osc1
    this.fmG = null;
    if (p.fm > 0) {
      this.fmG = ctx.createGain();
      this.fmG.gain.value = p.fm * p.fm * f * 10;
      this.osc2[0].connect(this.fmG);
    }

    // --- Oscilador 1 con unísono ---
    this.g1 = ctx.createGain();
    this.g1.gain.value = p.o1Nivel;
    this.g1.connect(this.mezcla);
    const n1 = Math.max(1, p.o1Voces | 0);
    const det1 = p.o1Oct * 1200 + p.o1Semi * 100 + p.o1Fino;
    this.osc1 = [];
    for (let i = 0; i < n1; i++) {
      const o = ctx.createOscillator();
      ponerOnda(ctx, o, p.o1Onda);
      const pos = n1 > 1 ? (i / (n1 - 1) - 0.5) * 2 : 0;
      o.detune.value = det1 + pos * p.o1Detune + (n1 > 1 ? (Math.random() - 0.5) * 3 : 0);
      const gg = ctx.createGain(); gg.gain.value = 1 / Math.sqrt(n1);
      o.connect(gg);
      if (n1 > 1 && ctx.createStereoPanner) {
        const pan = ctx.createStereoPanner(); pan.pan.value = pos * p.o1Ancho;
        gg.connect(pan); pan.connect(this.g1);
      } else gg.connect(this.g1);
      if (this.fmG) this.fmG.connect(o.frequency);
      this.osc1.push(o); this.oscs.push(o);
    }

    // --- Sub ---
    if (p.subNivel > 0) {
      const o = ctx.createOscillator();
      o.type = p.subOnda === 'square' ? 'square' : 'sine';
      o.detune.value = -1200 + p.o1Fino;
      const g = ctx.createGain(); g.gain.value = p.subNivel * (o.type === 'square' ? 0.5 : 0.9);
      o.connect(g); g.connect(this.mezcla);
      this.sub = o; this.oscs.push(o); this.gSub = g;
    }

    // Frecuencia, glide, bend y vibrato para todos los osciladores
    const glide = p.glide > 0 && freqDesde ? p.glide : 0;
    for (const o of this.oscs) {
      if (glide) {
        o.frequency.setValueAtTime(freqDesde, t);
        o.frequency.exponentialRampToValueAtTime(f, t + glide);
      } else o.frequency.setValueAtTime(f, t);
      s.bendFuente.connect(o.detune);
      s.lfoTonoG.connect(o.detune);
    }
    if (this.fmG && glide) {
      this.fmG.gain.setValueAtTime(p.fm * p.fm * freqDesde * 10, t);
      this.fmG.gain.exponentialRampToValueAtTime(p.fm * p.fm * f * 10, t + glide);
    }

    // --- Ruido ---
    if (p.ruido > 0) {
      const r = ctx.createBufferSource();
      r.buffer = bufferRuido(ctx); r.loop = true;
      r.loopStart = Math.random();
      const g = ctx.createGain(); g.gain.value = p.ruido * 0.6;
      r.connect(g); g.connect(this.mezcla);
      this.ruido = r; this.gRuido = g; this.fuentes.push(r);
    }

    // Envolventes
    this.pico = (1 - p.velAmp) + p.velAmp * vel;
    this.envFiltroCents = p.envFiltro * 6000;
    this.atacar(t);

    for (const o of this.oscs) o.start(t);
    for (const r of this.fuentes) r.start(t, Math.random());
  }

  corteBase() {
    const p = this.s.p;
    let c = p.corte * Math.pow(2, p.segTecla * (this.nota - 60) / 12) * Math.pow(2, p.velFiltro * (this.vel - 0.6) * 3);
    return clamp(c, 20, 20000);
  }

  atacar(t) {
    const p = this.s.p;
    const A = Math.max(p.aA, 0.002), D = Math.max(p.aD, 0.005);
    const g = this.vca.gain;
    g.cancelScheduledValues(t);
    g.setValueAtTime(0, t);
    g.linearRampToValueAtTime(this.pico, t + A);
    g.setTargetAtTime(this.pico * p.aS, t + A, D / 3);
    const fA = Math.max(p.fA, 0.002), fD = Math.max(p.fD, 0.005);
    for (const fl of [this.f1, this.f2]) {
      if (!fl) continue;
      fl.detune.cancelScheduledValues(t);
      fl.detune.setValueAtTime(0, t);
      fl.detune.linearRampToValueAtTime(this.envFiltroCents, t + fA);
      fl.detune.setTargetAtTime(this.envFiltroCents * p.fS, t + fA, fD / 3);
    }
    this.tAtaque = t;
    this.A = A; this.D = D; this.S = p.aS; this.fA_ = fA; this.fD_ = fD; this.fS_ = p.fS;
  }

  // Cambio de nota sin re-disparar (legato)
  deslizarA(nota, t, retrig) {
    const p = this.s.p;
    const f = mtof(nota);
    const tg = Math.max(p.glide, 0.003);
    for (const o of this.oscs) {
      o.frequency.cancelScheduledValues(t);
      o.frequency.setTargetAtTime(f, t, tg / 3);
    }
    if (this.fmG) this.fmG.gain.setTargetAtTime(p.fm * p.fm * f * 10, t, tg / 3);
    this.nota = nota;
    if (retrig) this.atacar(t);
  }

  soltar(t, rapido = false) {
    if (this.soltada) return;
    this.soltada = true;
    const p = this.s.p;
    const ctx = this.s.ctx;
    t = Math.max(t, ctx.currentTime);
    const R = rapido ? 0.015 : Math.max(p.aR, 0.01);
    const fR = rapido ? 0.015 : Math.max(p.fR, 0.01);
    const vAmp = this.pico * valorADSR(t, this.tAtaque, this.A, this.D, this.S);
    const g = this.vca.gain;
    g.cancelScheduledValues(t);
    g.setValueAtTime(vAmp, t);
    g.setTargetAtTime(0, t, R / 4);
    const vF = this.envFiltroCents * valorADSR(t, this.tAtaque, this.fA_, this.fD_, this.fS_);
    for (const fl of [this.f1, this.f2]) {
      if (!fl) continue;
      fl.detune.cancelScheduledValues(t);
      fl.detune.setValueAtTime(vF, t);
      fl.detune.setTargetAtTime(0, t, fR / 4);
    }
    const fin = t + R * 1.6 + 0.05;
    this.tFin = fin;
    for (const o of this.oscs) { try { o.stop(fin); } catch (e) { } }
    for (const r of this.fuentes) { try { r.stop(fin); } catch (e) { } }
    const ms = (fin - ctx.currentTime) * 1000 + 100;
    clearTimeout(this.tLimpieza);
    this.tLimpieza = setTimeout(() => this.desconectar(), ms);
  }

  // corta una voz aunque ya tuviera una relajación programada más adelante
  recortar(t, rapido = true) { this.soltada = false; this.soltar(t, rapido); }

  desconectar() {
    try { this.vca.disconnect(); } catch (e) { }
    try { this.s.lfoFiltroG.disconnect(this.f1.detune); } catch (e) { }
    if (this.f2) try { this.s.lfoFiltroG.disconnect(this.f2.detune); } catch (e) { }
    for (const o of this.oscs) {
      try { this.s.bendFuente.disconnect(o.detune); } catch (e) { }
      try { this.s.lfoTonoG.disconnect(o.detune); } catch (e) { }
      try { o.disconnect(); } catch (e) { }
    }
    const i = this.s.voces.indexOf(this);
    if (i >= 0) this.s.voces.splice(i, 1);
  }

  // actualizar en vivo los parámetros que cambian mientras suena
  actualizar(k) {
    const p = this.s.p, ctx = this.s.ctx, t = ctx.currentTime;
    if (k === 'corte' || k === 'segTecla' || k === 'velFiltro') {
      const c = this.corteBase();
      this.f1.frequency.setTargetAtTime(c, t, 0.02);
      if (this.f2) this.f2.frequency.setTargetAtTime(c, t, 0.02);
    } else if (k === 'reso') {
      const q = this.f2 ? p.reso * 0.7 : p.reso;
      this.f1.Q.setTargetAtTime(q, t, 0.02);
      if (this.f2) this.f2.Q.setTargetAtTime(q, t, 0.02);
    } else if (k === 'filtroTipo') {
      this.f1.type = p.filtroTipo; if (this.f2) this.f2.type = p.filtroTipo;
    } else if (k === 'o1Nivel') this.g1.gain.setTargetAtTime(p.o1Nivel, t, 0.02);
    else if (k === 'o2Nivel') this.g2.gain.setTargetAtTime(p.o2Nivel, t, 0.02);
    else if (k === 'subNivel' && this.gSub) this.gSub.gain.setTargetAtTime(p.subNivel * 0.8, t, 0.02);
    else if (k === 'ruido' && this.gRuido) this.gRuido.gain.setTargetAtTime(p.ruido * 0.6, t, 0.02);
    else if (k === 'fm' && this.fmG) this.fmG.gain.setTargetAtTime(p.fm * p.fm * mtof(this.nota) * 10, t, 0.02);
    else if (k === 'o1Fino' || k === 'o1Semi' || k === 'o1Oct' || k === 'o1Detune') {
      const n1 = this.osc1.length, det1 = p.o1Oct * 1200 + p.o1Semi * 100 + p.o1Fino;
      this.osc1.forEach((o, i) => { const pos = n1 > 1 ? (i / (n1 - 1) - 0.5) * 2 : 0; o.detune.setTargetAtTime(det1 + pos * p.o1Detune, t, 0.02); });
    } else if (k === 'o2Fino' || k === 'o2Semi' || k === 'o2Oct') {
      const det2 = p.o2Oct * 1200 + p.o2Semi * 100 + p.o2Fino;
      this.osc2.forEach(o => o.detune.setTargetAtTime(det2, t, 0.02));
    } else if (k === 'o1Onda') this.osc1.forEach(o => ponerOnda(ctx, o, p.o1Onda));
    else if (k === 'o2Onda') this.osc2.forEach(o => ponerOnda(ctx, o, p.o2Onda));
  }
}

// ============================================================
//  Efectos (cadena propia de cada instrumento)
// ============================================================
class Efectos {
  constructor(ctx, salida) {
    this.ctx = ctx;
    this.entrada = ctx.createGain();
    // Distorsión
    this.distSeca = ctx.createGain(); this.distMojada = ctx.createGain();
    this.shaper = ctx.createWaveShaper(); this.shaper.oversample = '4x';
    this.distPost = ctx.createGain();
    this.nodoDist = ctx.createGain();
    this.entrada.connect(this.distSeca); this.distSeca.connect(this.nodoDist);
    this.entrada.connect(this.shaper); this.shaper.connect(this.distPost); this.distPost.connect(this.distMojada); this.distMojada.connect(this.nodoDist);

    // EQ
    this.graves = ctx.createBiquadFilter(); this.graves.type = 'lowshelf'; this.graves.frequency.value = 180;
    this.agudos = ctx.createBiquadFilter(); this.agudos.type = 'highshelf'; this.agudos.frequency.value = 4500;
    this.nodoDist.connect(this.graves); this.graves.connect(this.agudos);

    // Coro (dos líneas moduladas, una por lado)
    this.nodoCoro = ctx.createGain();
    this.agudos.connect(this.nodoCoro);
    this.coroMojado = ctx.createGain(); this.coroMojado.gain.value = 0;
    this.coroLfo = ctx.createOscillator(); this.coroLfo.frequency.value = 0.6; this.coroLfo.start();
    const merger = ctx.createChannelMerger(2);
    this.coroLineas = [0, 1].map(i => {
      const d = ctx.createDelay(0.05); d.delayTime.value = 0.012 + i * 0.004;
      const prof = ctx.createGain(); prof.gain.value = 0.003;
      if (i === 0) this.coroLfo.connect(prof);
      else { const inv = ctx.createGain(); inv.gain.value = -1; this.coroLfo.connect(inv); inv.connect(prof); }
      prof.connect(d.delayTime);
      this.agudos.connect(d); d.connect(merger, 0, i);
      return { d, prof };
    });
    merger.connect(this.coroMojado); this.coroMojado.connect(this.nodoCoro);

    // Eco (delay estéreo con realimentación cruzada)
    this.nodoEco = ctx.createGain();
    this.nodoCoro.connect(this.nodoEco);
    this.ecoEnvio = ctx.createGain(); this.ecoEnvio.gain.value = 0;
    this.ecoL = ctx.createDelay(4); this.ecoR = ctx.createDelay(4);
    this.ecoFb = ctx.createGain(); this.ecoFb.gain.value = 0.35;
    this.ecoFiltro = ctx.createBiquadFilter(); this.ecoFiltro.type = 'lowpass'; this.ecoFiltro.frequency.value = 5000;
    const mEco = ctx.createChannelMerger(2);
    this.nodoCoro.connect(this.ecoEnvio);
    this.ecoEnvio.connect(this.ecoFiltro); this.ecoFiltro.connect(this.ecoL);
    this.ecoL.connect(this.ecoR); this.ecoR.connect(this.ecoFb); this.ecoFb.connect(this.ecoFiltro);
    this.ecoL.connect(mEco, 0, 0); this.ecoR.connect(mEco, 0, 1);
    mEco.connect(this.nodoEco);

    // Reverb (convolución con respuesta generada)
    this.salidaPre = ctx.createGain();
    this.nodoEco.connect(this.salidaPre);
    this.revEnvio = ctx.createGain(); this.revEnvio.gain.value = 0;
    this.conv = ctx.createConvolver();
    this.revPre = ctx.createDelay(0.1); this.revPre.delayTime.value = 0.015;
    this.nodoEco.connect(this.revEnvio); this.revEnvio.connect(this.revPre); this.revPre.connect(this.conv); this.conv.connect(this.salidaPre);

    this.salidaPre.connect(salida);
    this.tamRev = -1;
  }

  curvaDist(cant) {
    const n = 2048, c = new Float32Array(n), k = 1 + cant * 60;
    for (let i = 0; i < n; i++) { const x = i * 2 / n - 1; c[i] = Math.tanh(k * x) / Math.tanh(k); }
    return c;
  }

  generarIR(seg) {
    const ctx = this.ctx, sr = ctx.sampleRate, len = Math.floor(sr * seg);
    const b = ctx.createBuffer(2, len, sr);
    for (let ch = 0; ch < 2; ch++) {
      const d = b.getChannelData(ch);
      let lp = 0;
      for (let i = 0; i < len; i++) {
        const tt = i / len;
        const env = Math.pow(1 - tt, 2.2) * (i < sr * 0.005 ? i / (sr * 0.005) : 1);
        const r = Math.random() * 2 - 1;
        lp += (r - lp) * (0.6 - 0.45 * tt);   // se oscurece con el tiempo
        d[i] = lp * env;
      }
    }
    this.conv.buffer = b;
  }

  aplicar(p, bpm) {
    const t = this.ctx.currentTime;
    const d = p.dist;
    this.distSeca.gain.setTargetAtTime(1 - d * 0.9, t, 0.02);
    this.distMojada.gain.setTargetAtTime(d, t, 0.02);
    this.distPost.gain.setTargetAtTime(0.7 / (1 + d * 1.5), t, 0.02);
    if (this._d !== d) { this.shaper.curve = this.curvaDist(d); this._d = d; }
    this.graves.gain.setTargetAtTime(p.eqGraves, t, 0.02);
    this.agudos.gain.setTargetAtTime(p.eqAgudos, t, 0.02);
    this.coroMojado.gain.setTargetAtTime(p.coro * 0.8, t, 0.02);
    this.coroLfo.frequency.setTargetAtTime(p.coroVel, t, 0.05);
    this.coroLineas.forEach(l => l.prof.gain.setTargetAtTime(0.0005 + p.coroProf * 0.005, t, 0.05));
    this.ecoEnvio.gain.setTargetAtTime(p.eco, t, 0.02);
    const dt = Math.min(divisionASegundos(p.ecoTiempo, bpm), 3.9);
    this.ecoL.delayTime.setTargetAtTime(dt, t, 0.05);
    this.ecoR.delayTime.setTargetAtTime(dt, t, 0.05);
    this.ecoFb.gain.setTargetAtTime(Math.min(p.ecoRealim, 0.92), t, 0.02);
    this.ecoFiltro.frequency.setTargetAtTime(p.ecoTono, t, 0.02);
    this.revEnvio.gain.setTargetAtTime(p.reverb * 1.2, t, 0.02);
    if (Math.abs(this.tamRev - p.revTam) > 0.05) {
      this.tamRev = p.revTam;
      clearTimeout(this._tIR);
      this._tIR = setTimeout(() => this.generarIR(Math.max(0.2, p.revTam)), 60);
    }
  }
}

// ============================================================
//  Sintetizador (un instrumento = una pista)
// ============================================================
export class Sintetizador {
  constructor(ctx, destino, params = {}) {
    this.ctx = ctx;
    this.p = { ...PARAMS_DEF, ...params };
    this.voces = [];
    this.pilaMono = [];
    this.ultimaFreq = null;
    this.sustain = false;
    this.rueda = 0;
    this.bpm = 120;

    this.salida = ctx.createGain();
    this.paneo = ctx.createStereoPanner ? ctx.createStereoPanner() : ctx.createGain();
    this.salida.connect(this.paneo); this.paneo.connect(destino);
    this.efectos = new Efectos(ctx, this.salida);
    this.trem = ctx.createGain();
    this.trem.connect(this.efectos.entrada);
    this.busVoces = ctx.createGain();
    this.busVoces.gain.value = 0.35;
    this.busVoces.connect(this.trem);

    // Pitch bend
    this.bendFuente = ctx.createConstantSource();
    this.bendFuente.offset.value = 0; this.bendFuente.start();

    // LFO global del instrumento
    this.lfo = ctx.createOscillator(); this.lfo.start();
    this.lfoTonoG = ctx.createGain(); this.lfoFiltroG = ctx.createGain(); this.lfoAmpG = ctx.createGain();
    this.lfoPanG = ctx.createGain();
    this.lfo.connect(this.lfoTonoG); this.lfo.connect(this.lfoFiltroG); this.lfo.connect(this.lfoAmpG); this.lfo.connect(this.lfoPanG);
    this.lfoAmpG.connect(this.trem.gain);
    if (this.paneo.pan) this.lfoPanG.connect(this.paneo.pan);

    this.aplicarTodo();
  }

  aplicarTodo() {
    this.efectos.aplicar(this.p, this.bpm);
    this.aplicarLfo();
    const t = this.ctx.currentTime;
    this.salida.gain.setTargetAtTime(this.p.volumen, t, 0.02);
    if (this.paneo.pan) this.paneo.pan.setTargetAtTime(this.p.paneo, t, 0.02);
  }

  aplicarLfo(t = this.ctx.currentTime) {
    const p = this.p, w = this.rueda * p.modCantidad;
    ponerOndaLfo(this.ctx, this.lfo, p.lfoOnda);
    this.lfo.frequency.setTargetAtTime(p.lfoVel, t, 0.02);
    const vib = p.lfoTono + (p.modDestino === 'vibrato' ? w * 60 : 0);
    const fil = p.lfoFiltro + (p.modDestino === 'filtro' ? w * 3600 : 0);
    const amp = Math.min(1, p.lfoAmp + (p.modDestino === 'tremolo' ? w : 0));
    this.lfoTonoG.gain.setTargetAtTime(vib, t, 0.02);
    this.lfoFiltroG.gain.setTargetAtTime(fil, t, 0.02);
    this.lfoAmpG.gain.setTargetAtTime(amp / 2, t, 0.02);
    this.trem.gain.setTargetAtTime(1 - amp / 2, t, 0.02);
    this.lfoPanG.gain.setTargetAtTime(p.lfoPan, t, 0.02);
  }

  setBpm(bpm) { this.bpm = bpm; this.efectos.aplicar(this.p, bpm); }

  set(k, v) {
    this.p[k] = v;
    if (['dist', 'coro', 'coroVel', 'coroProf', 'eco', 'ecoTiempo', 'ecoRealim', 'ecoTono', 'reverb', 'revTam', 'eqGraves', 'eqAgudos'].includes(k)) this.efectos.aplicar(this.p, this.bpm);
    else if (k.startsWith('lfo') || k.startsWith('mod')) this.aplicarLfo();
    else if (k === 'volumen') this.salida.gain.setTargetAtTime(v, this.ctx.currentTime, 0.02);
    else if (k === 'paneo' && this.paneo.pan) this.paneo.pan.setTargetAtTime(v, this.ctx.currentTime, 0.02);
    else for (const voz of this.voces) if (!voz.soltada) voz.actualizar(k);
  }

  cargar(params) {
    this.todasOff(true);
    this.p = { ...PARAMS_DEF, ...params };
    this.aplicarTodo();
  }

  // vel: 0..1
  notaOn(nota, vel = 0.8, t = this.ctx.currentTime) {
    const p = this.p;
    t = Math.max(t, this.ctx.currentTime);
    if (p.modo !== 'poli') {
      this.pilaMono = this.pilaMono.filter(n => n !== nota);
      this.pilaMono.push(nota);
      const viva = this.voces.find(v => !v.soltada);
      if (viva) {
        viva.deslizarA(nota, t, p.modo === 'mono');
        viva.sostenida = false;
        this.ultimaFreq = mtof(nota);
        return viva;
      }
    } else {
      // re-disparo de la misma nota
      for (const v of this.voces) if (v.nota === nota && !v.soltada) v.soltar(t, true);
      const activas = this.voces.filter(v => !v.tFin || v.tFin > t + 0.03);
      if (activas.length >= MAX_VOCES) activas[0].recortar(t, true);
    }
    const desde = p.glide > 0 ? this.ultimaFreq : null;
    const voz = new Voz(this, nota, vel, t, desde);
    this.voces.push(voz);
    this.ultimaFreq = mtof(nota);
    return voz;
  }

  notaOff(nota, t = this.ctx.currentTime) {
    const p = this.p;
    if (p.modo !== 'poli') {
      const eraUltima = this.pilaMono[this.pilaMono.length - 1] === nota;
      this.pilaMono = this.pilaMono.filter(n => n !== nota);
      const viva = this.voces.find(v => !v.soltada);
      if (!viva) return;
      if (this.pilaMono.length && eraUltima) {
        const ant = this.pilaMono[this.pilaMono.length - 1];
        viva.deslizarA(ant, t, false);
        this.ultimaFreq = mtof(ant);
        return;
      }
      if (!this.pilaMono.length) {
        if (this.sustain) viva.sostenida = true; else viva.soltar(t);
      }
      return;
    }
    for (const v of this.voces) {
      if (v.nota === nota && !v.soltada) {
        if (this.sustain) v.sostenida = true; else v.soltar(t);
      }
    }
  }

  pedal(on, t = this.ctx.currentTime) {
    this.sustain = on;
    if (!on) for (const v of this.voces) if (v.sostenida && !v.soltada) { v.sostenida = false; v.soltar(t); }
  }

  // v: -1..1
  bend(v, t = this.ctx.currentTime) {
    const c = v * this.p.rangoBend * 100;
    this.bendFuente.offset.setTargetAtTime(c, Math.max(t, this.ctx.currentTime), 0.005);
  }

  // v: 0..1
  modRueda(v, t) { this.rueda = v; this.aplicarLfo(t); }

  todasOff(rapido = false) {
    this.pilaMono = [];
    this.sustain = false;
    const t = this.ctx.currentTime;
    for (const v of [...this.voces]) v.soltar(t, rapido);
  }

  destruir() {
    this.todasOff(true);
    setTimeout(() => { try { this.paneo.disconnect(); } catch (e) { } try { this.lfo.stop(); this.bendFuente.stop(); this.efectos.coroLfo.stop(); } catch (e) { } }, 300);
  }
}

function ponerOndaLfo(ctx, osc, tipo) {
  if (osc._tipo === tipo) return;
  osc._tipo = tipo;
  if (tipo === 'rampaBaja') {
    const N = 32, re = new Float32Array(N), im = new Float32Array(N);
    for (let n = 1; n < N; n++) im[n] = -1 / n;
    osc.setPeriodicWave(ctx.createPeriodicWave(re, im));
  } else osc.type = tipo;
}

// ============================================================
//  Presets de fábrica
// ============================================================
export const PRESETS = {
  'Init (básico)': {},
  'Supersierra Trance': { o1Onda: 'sawtooth', o1Voces: 7, o1Detune: 28, o1Ancho: 1, o2Onda: 'sawtooth', o2Oct: 1, o2Nivel: 0.25, o2Fino: 3, corte: 5200, reso: 1, envFiltro: 0.15, aA: 0.01, aS: 0.85, aR: 0.5, reverb: 0.3, revTam: 3, eco: 0.25, ecoTiempo: '1/8.', coro: 0.2 },
  'Bajo ácido 303': { modo: 'legato', glide: 0.07, o1Onda: 'sawtooth', o2Nivel: 0, corte: 380, reso: 14, envFiltro: 0.55, fA: 0.003, fD: 0.22, fS: 0, fR: 0.1, aA: 0.003, aD: 0.4, aS: 0.7, aR: 0.08, dist: 0.35, reverb: 0.05, o1Oct: -1, segTecla: 0.3 },
  'Bajo sub profundo': { o1Onda: 'triangle', o1Oct: -1, o2Nivel: 0, subNivel: 0.9, subOnda: 'sine', corte: 900, reso: 0.8, envFiltro: 0.2, aA: 0.003, aD: 0.5, aS: 0.9, aR: 0.15, reverb: 0, eqGraves: 4 },
  'Bajo Moog': { modo: 'mono', o1Onda: 'sawtooth', o1Oct: -1, o2Onda: 'square', o2Oct: -1, o2Fino: -6, o2Nivel: 0.5, subNivel: 0.4, pendiente: 24, corte: 420, reso: 4, envFiltro: 0.45, fD: 0.3, fS: 0.15, aS: 0.9, aR: 0.12, dist: 0.12, reverb: 0.03, glide: 0.02 },
  'Pad cálido': { o1Onda: 'sawtooth', o1Voces: 5, o1Detune: 16, o2Onda: 'triangle', o2Oct: 1, o2Nivel: 0.3, pendiente: 24, corte: 1300, reso: 1.2, envFiltro: 0.25, fA: 1.2, fD: 1.5, fS: 0.5, fR: 2, aA: 0.9, aD: 1, aS: 0.85, aR: 2.2, lfoFiltro: 250, lfoVel: 0.3, coro: 0.5, reverb: 0.45, revTam: 4.5, velAmp: 0.3 },
  'Cuerdas analógicas': { o1Onda: 'sawtooth', o1Voces: 4, o1Detune: 12, o2Onda: 'sawtooth', o2Fino: -9, o2Nivel: 0.5, corte: 2600, reso: 0.7, envFiltro: 0.1, aA: 0.35, aD: 0.5, aS: 0.9, aR: 1.1, coro: 0.7, coroVel: 0.4, reverb: 0.4, revTam: 3.5, lfoTono: 4, lfoVel: 5.5, eqAgudos: -3 },
  'Piano eléctrico FM': { o1Onda: 'sine', o2Onda: 'sine', o2Oct: 1, o2Semi: 7, o2Fino: 0, o2Nivel: 0.05, fm: 0.32, filtroTipo: 'lowpass', corte: 6000, reso: 0.5, envFiltro: 0, aA: 0.002, aD: 1.8, aS: 0.15, aR: 0.6, velAmp: 0.85, coro: 0.35, coroVel: 1.5, reverb: 0.2, lfoAmp: 0.12, lfoVel: 4.5 },
  'Campanas de cristal': { o1Onda: 'sine', o2Onda: 'sine', o2Oct: 2, o2Semi: 2, o2Fino: 14, o2Nivel: 0, fm: 0.42, corte: 9000, envFiltro: 0, aA: 0.002, aD: 2.5, aS: 0, aR: 2.5, eco: 0.3, ecoTiempo: '1/4.', reverb: 0.5, revTam: 4 },
  'Órgano de rock': { o1Onda: 'organo', o2Onda: 'organo', o2Oct: 1, o2Nivel: 0.3, corte: 7000, envFiltro: 0, aA: 0.004, aD: 0.1, aS: 1, aR: 0.06, velAmp: 0, dist: 0.2, coro: 0.6, coroVel: 6.5, coroProf: 0.3, reverb: 0.18 },
  'Lead cuadrado 8-bit': { modo: 'legato', glide: 0.04, o1Onda: 'pulso', o2Onda: 'square', o2Oct: 1, o2Nivel: 0.15, corte: 8000, envFiltro: 0, aA: 0.002, aD: 0.1, aS: 0.9, aR: 0.05, lfoTono: 0, modDestino: 'vibrato', eco: 0.2, ecoTiempo: '1/8', reverb: 0.1 },
  'Lead chillón': { modo: 'legato', glide: 0.06, o1Onda: 'sawtooth', o1Voces: 3, o1Detune: 10, o2Onda: 'square', o2Semi: 7, o2Nivel: 0.3, corte: 2200, reso: 6, envFiltro: 0.35, fD: 0.6, fS: 0.4, dist: 0.25, eco: 0.3, ecoTiempo: '1/8.', reverb: 0.2 },
  'Pluck brillante': { o1Onda: 'sawtooth', o1Voces: 3, o1Detune: 10, o2Onda: 'pulso', o2Oct: 1, o2Nivel: 0.2, corte: 600, reso: 3, envFiltro: 0.7, fA: 0.001, fD: 0.18, fS: 0, fR: 0.15, aA: 0.001, aD: 0.35, aS: 0, aR: 0.3, eco: 0.3, ecoTiempo: '1/8.', reverb: 0.25 },
  'Brass sintético': { o1Onda: 'sawtooth', o1Voces: 2, o1Detune: 8, o2Onda: 'sawtooth', o2Fino: -5, o2Nivel: 0.6, pendiente: 24, corte: 700, reso: 1.5, envFiltro: 0.45, fA: 0.08, fD: 0.5, fS: 0.45, aA: 0.04, aS: 0.85, aR: 0.25, reverb: 0.2, coro: 0.2 },
  'Coro vocal': { o1Onda: 'voz', o1Voces: 5, o1Detune: 14, o2Onda: 'voz', o2Oct: 1, o2Nivel: 0.2, corte: 3500, envFiltro: 0, aA: 0.5, aS: 0.9, aR: 1.5, lfoTono: 6, lfoVel: 5, coro: 0.6, reverb: 0.55, revTam: 4 },
  'Atmósfera ruidosa': { o1Onda: 'triangle', o2Onda: 'hueco', o2Oct: 1, o2Nivel: 0.3, ruido: 0.35, filtroTipo: 'bandpass', corte: 1200, reso: 4, envFiltro: 0.3, fA: 2, fD: 2, fS: 0.5, aA: 1.5, aS: 0.8, aR: 3, lfoFiltro: 1500, lfoVel: 0.15, lfoPan: 0.6, reverb: 0.7, revTam: 6, eco: 0.3, ecoTiempo: '1/4' },
  'Wobble dubstep': { modo: 'mono', o1Onda: 'sawtooth', o1Oct: -1, o1Voces: 3, o1Detune: 12, o2Onda: 'square', o2Oct: -1, o2Nivel: 0.5, subNivel: 0.6, pendiente: 24, corte: 300, reso: 8, envFiltro: 0.1, lfoFiltro: 3600, lfoVel: 3, lfoOnda: 'sine', modDestino: 'filtro', dist: 0.45, aS: 1, aR: 0.1 },
  'Percusión sintética': { o1Onda: 'sine', o1Oct: -1, o2Nivel: 0, ruido: 0.4, corte: 3000, envFiltro: 0.4, fD: 0.08, fS: 0, aA: 0.001, aD: 0.18, aS: 0, aR: 0.12, velAmp: 1, glide: 0, reverb: 0.1, dist: 0.2 },
  'Arpa mística': { o1Onda: 'triangle', o2Onda: 'sine', o2Oct: 1, o2Nivel: 0.4, fm: 0.12, corte: 4000, envFiltro: 0.3, fD: 0.6, fS: 0, aA: 0.002, aD: 1.4, aS: 0, aR: 1.2, eco: 0.35, ecoTiempo: '1/8.', ecoRealim: 0.5, reverb: 0.5, revTam: 4.5 }
};

// Generador de sonidos al azar (pero con sentido musical)
export function presetAleatorio() {
  const r = (a, b) => a + Math.random() * (b - a);
  const elegir = arr => arr[Math.floor(Math.random() * arr.length)];
  const ondas = ONDAS.map(o => o[0]);
  const pad = Math.random() < 0.35;
  return {
    o1Onda: elegir(ondas), o1Oct: elegir([-1, 0, 0, 0, 1]), o1Voces: elegir([1, 1, 3, 5, 7]), o1Detune: r(5, 30), o1Ancho: r(0.3, 1),
    o2Onda: elegir(ondas), o2Oct: elegir([-1, 0, 0, 1, 1, 2]), o2Semi: elegir([0, 0, 0, 7, 12, 5, -5]), o2Fino: r(-12, 12), o2Nivel: r(0, 0.6),
    fm: Math.random() < 0.25 ? r(0.05, 0.5) : 0,
    subNivel: Math.random() < 0.3 ? r(0.2, 0.8) : 0, ruido: Math.random() < 0.2 ? r(0.05, 0.3) : 0,
    filtroTipo: elegir(['lowpass', 'lowpass', 'lowpass', 'bandpass', 'highpass']), pendiente: elegir([12, 24]),
    corte: Math.exp(r(Math.log(250), Math.log(7000))), reso: r(0.5, 10), envFiltro: r(-0.2, 0.7), segTecla: r(0, 0.8),
    fA: pad ? r(0.2, 2) : r(0.001, 0.1), fD: r(0.1, 1.5), fS: r(0, 0.8), fR: r(0.1, 2),
    aA: pad ? r(0.3, 1.5) : r(0.001, 0.05), aD: r(0.1, 1.5), aS: r(0, 1), aR: pad ? r(0.8, 3) : r(0.05, 0.8),
    lfoOnda: elegir(['sine', 'triangle', 'square', 'sawtooth']), lfoVel: r(0.1, 8), lfoTono: Math.random() < 0.3 ? r(0, 20) : 0,
    lfoFiltro: Math.random() < 0.4 ? r(0, 2000) : 0, lfoAmp: Math.random() < 0.2 ? r(0, 0.5) : 0,
    modo: elegir(['poli', 'poli', 'poli', 'mono', 'legato']), glide: Math.random() < 0.3 ? r(0.01, 0.15) : 0,
    dist: Math.random() < 0.3 ? r(0, 0.5) : 0, coro: Math.random() < 0.4 ? r(0, 0.7) : 0,
    eco: Math.random() < 0.5 ? r(0, 0.4) : 0, ecoTiempo: elegir(['1/4', '1/8', '1/8.', '1/16', '1/4.']),
    reverb: r(0, 0.5), revTam: r(1, 5)
  };
}
