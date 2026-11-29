// ============================================================
//  SINT — Lectura y escritura de archivos MIDI estándar (.mid)
//  Formato interno: pistas con notas en tiempos de negra (beats)
//  { nombre, notas:[{nota, vel(1-127), ini, dur}], ccs:[{t, cc, val}], bends:[{t, val(-1..1)}] }
// ============================================================

const PPQ = 480;

function vlq(n) {
  n = Math.max(0, Math.round(n));
  const bytes = [n & 0x7f];
  while ((n >>= 7)) bytes.unshift((n & 0x7f) | 0x80);
  return bytes;
}
const txt = s => Array.from(new TextEncoder().encode(s));
const u32 = n => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const u16 = n => [(n >> 8) & 255, n & 255];

function chunkPista(eventos) {
  // eventos: [{tick, datos:[...] }] ya ordenados
  const out = [];
  let ultimo = 0;
  for (const e of eventos) {
    out.push(...vlq(e.tick - ultimo), ...e.datos);
    ultimo = e.tick;
  }
  out.push(0, 0xff, 0x2f, 0x00);
  return [...txt('MTrk'), ...u32(out.length), ...out];
}

export function exportarMIDI(pistas, bpm, compas = 4) {
  const pistasBytes = [];
  // Pista de tempo
  const mpq = Math.round(60000000 / bpm);
  const denomPot = 2; // x/4
  const t0 = [
    { tick: 0, datos: [0xff, 0x03, ...vlq(txt('SINT').length), ...txt('SINT')] },
    { tick: 0, datos: [0xff, 0x51, 0x03, (mpq >> 16) & 255, (mpq >> 8) & 255, mpq & 255] },
    { tick: 0, datos: [0xff, 0x58, 0x04, compas, denomPot, 24, 8] }
  ];
  pistasBytes.push(chunkPista(t0));

  let canal = 0;
  for (const p of pistas) {
    const ch = canal === 9 ? ++canal : canal; canal++;
    const c = ch & 15;
    const ev = [];
    const nombre = txt(p.nombre || 'Pista');
    ev.push({ tick: 0, orden: 0, datos: [0xff, 0x03, ...vlq(nombre.length), ...nombre] });
    if (p.prog != null) ev.push({ tick: 0, orden: 0, datos: [0xc0 | c, p.prog & 127] });
    for (const n of p.notas) {
      const ti = Math.round(n.ini * PPQ), tf = Math.round((n.ini + n.dur) * PPQ);
      ev.push({ tick: ti, orden: 2, datos: [0x90 | c, n.nota & 127, Math.max(1, Math.min(127, Math.round(n.vel)))] });
      ev.push({ tick: Math.max(tf, ti + 1), orden: 1, datos: [0x80 | c, n.nota & 127, 0] });
    }
    for (const e of p.ccs || []) ev.push({ tick: Math.round(e.t * PPQ), orden: 1, datos: [0xb0 | c, e.cc & 127, e.val & 127] });
    for (const e of p.bends || []) {
      const v = Math.max(0, Math.min(16383, Math.round((e.val + 1) * 8192)));
      ev.push({ tick: Math.round(e.t * PPQ), orden: 1, datos: [0xe0 | c, v & 127, (v >> 7) & 127] });
    }
    ev.sort((a, b) => a.tick - b.tick || a.orden - b.orden);
    pistasBytes.push(chunkPista(ev));
  }
  const cab = [...txt('MThd'), ...u32(6), ...u16(1), ...u16(pistasBytes.length), ...u16(PPQ)];
  const total = cab.concat(...pistasBytes);
  return new Uint8Array(total);
}

export function importarMIDI(buffer) {
  const d = new DataView(buffer);
  let pos = 0;
  const leerStr = n => { let s = ''; for (let i = 0; i < n; i++) s += String.fromCharCode(d.getUint8(pos++)); return s; };
  const leerVLQ = () => { let v = 0, b; do { b = d.getUint8(pos++); v = (v << 7) | (b & 0x7f); } while (b & 0x80); return v; };
  if (leerStr(4) !== 'MThd') throw new Error('No es un archivo MIDI válido');
  const lenCab = d.getUint32(pos); pos += 4;
  const formato = d.getUint16(pos); const nPistas = d.getUint16(pos + 2); const div = d.getUint16(pos + 4);
  pos += lenCab;
  if (div & 0x8000) throw new Error('Formato de tiempo SMPTE no soportado');
  const ppq = div;
  let bpm = null;
  const pistas = [];

  for (let tr = 0; tr < nPistas && pos < d.byteLength; tr++) {
    const id = leerStr(4); const len = d.getUint32(pos); pos += 4;
    const fin = pos + len;
    if (id !== 'MTrk') { pos = fin; continue; }
    let tick = 0, status = 0, nombre = '';
    // por canal
    const porCanal = {};
    const getC = c => porCanal[c] || (porCanal[c] = { notas: [], ccs: [], bends: [], abiertas: {} });
    while (pos < fin) {
      tick += leerVLQ();
      let b = d.getUint8(pos);
      if (b & 0x80) { status = b; pos++; }
      if (status === 0xff) {
        const tipo = d.getUint8(pos++); const l = leerVLQ();
        if (tipo === 0x51 && bpm === null) bpm = 60000000 / ((d.getUint8(pos) << 16) | (d.getUint8(pos + 1) << 8) | d.getUint8(pos + 2));
        if (tipo === 0x03) { const s = []; for (let i = 0; i < l; i++) s.push(d.getUint8(pos + i)); try { nombre = new TextDecoder().decode(new Uint8Array(s)); } catch (e) { } }
        pos += l;
        continue;
      }
      if (status === 0xf0 || status === 0xf7) { const l = leerVLQ(); pos += l; continue; }
      const tipo = status & 0xf0, c = status & 15;
      const d1 = d.getUint8(pos++);
      const d2 = (tipo === 0xc0 || tipo === 0xd0) ? 0 : d.getUint8(pos++);
      const t = tick / ppq;
      const C = getC(c);
      if (tipo === 0x90 && d2 > 0) {
        (C.abiertas[d1] || (C.abiertas[d1] = [])).push({ nota: d1, vel: d2, ini: t });
      } else if (tipo === 0x80 || (tipo === 0x90 && d2 === 0)) {
        const pila = C.abiertas[d1];
        if (pila && pila.length) { const n = pila.shift(); n.dur = Math.max(t - n.ini, 1 / 64); C.notas.push(n); }
      } else if (tipo === 0xb0) C.ccs.push({ t, cc: d1, val: d2 });
      else if (tipo === 0xc0) { if (C.prog === undefined) C.prog = d1; }
      else if (tipo === 0xe0) C.bends.push({ t, val: (((d2 << 7) | d1) - 8192) / 8192 });
    }
    pos = fin;
    for (const [c, C] of Object.entries(porCanal)) {
      for (const pila of Object.values(C.abiertas)) for (const n of pila) { n.dur = 0.5; C.notas.push(n); }
      if (!C.notas.length) continue;
      C.notas.sort((a, b) => a.ini - b.ini);
      pistas.push({ nombre: (nombre || `Pista ${pistas.length + 1}`) + (Object.keys(porCanal).length > 1 ? ` (canal ${+c + 1})` : ''), canal: +c, prog: C.prog, notas: C.notas, ccs: C.ccs, bends: C.bends });
    }
  }
  return { bpm: bpm ? Math.round(bpm * 100) / 100 : null, pistas, formato };
}
