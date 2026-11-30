// Arma barcos/<id>.json a partir de la lectura cruda de la ventana «Información del crucero» de TA.
// Lo usan el trabajador (cada barco nuevo) y rearmar_barcos.js (rehacer todos desde barcos/<id>.raw.json).
const fs = require('fs'), path = require('path');
const limpia = u => String(u || '').replace(/^https?:\/\/contents\.odysol\.com\/+/i, 'https://contents.odysol.com/');

function compactarBarco(o, dir = 'barcos') {
  const r = o.raw || {}, info = r.info || {};
  const hl = (info.lis || []).filter(x => !/\+\s*M[aá]s/i.test(x) && x.length < 220).slice(0, 10);
  const desc = (info.ps || []).slice().sort((a, b) => b.length - a.length)[0] || '';
  // tarjetas de secciones: se descarta la foto principal del barco (no siempre es la primera); el título es el alt de la imagen
  const sec = {};
  for (const t of info.tarjetas || []) {
    if (/\/ship_\d+\.|^Ship image$/i.test(t.img + '') || /^Ship image$/i.test(t.alt || '') || /^SHIP HIGHLIGHTS/i.test(t.tx)) continue;
    let tit = (t.alt || '').trim(), d = t.tx;
    if (tit && d.toLowerCase().startsWith(tit.toLowerCase())) d = d.slice(tit.length).trim();
    else { const m = t.tx.match(/^(\S+(?:\s\S+){0,3}?)\s+(.*)$/); tit = tit || (m ? m[1] : t.tx); if (m && !t.alt) d = m[2]; }
    (sec[tit] = sec[tit] || []).push({ n: tit, img: limpia(t.img), d });
  }
  const gal = [...new Set(((r.gal && r.gal.imgs) || []).map(limpia).map(u => u.replace('/Images/', '/images/')))];
  const cam = ((r.cam && r.cam.tarjetas) || []).map(t => { const mm = t.tx.match(/^(.*?)\s+Ver m[aá]s\s*(.*)$/i); return { n: mm ? mm[1] : t.tx.slice(0, 60), img: limpia(t.img), d: mm ? mm[2].replace(/cubiertas:/i, '· Cubiertas:') : '' }; });
  const dat = ((r.dat && r.dat.texto) || '').replace(/Nota:.*$/i, '').split(/\s(?=[A-Z][A-Za-z\/\- ]{2,30}:\s)/).map(x => x.split(/:\s/)).filter(x => x.length >= 2 && x[0].length < 40).map(x => [x[0].trim(), x.slice(1).join(': ').trim()]);
  const vid = (info.videos || []).find(Boolean) || '';
  // textos en inglés ya traducidos (barcos/_es.json; se repiten entre barcos de la misma naviera)
  let D = {}; try { D = JSON.parse(fs.readFileSync(path.join(dir, '_es.json'), 'utf8')); } catch {}
  const E = t => D[String(t || '').trim()] || t;
  return { id: o.id, fecha: o.fecha, hl: hl.map(E), desc: E(desc), vid, gal,
    sec: Object.keys(sec).map(k => ({ t: E(k), items: sec[k].map(x => Object.assign(x, { n: E(x.n), d: E(x.d) })) })), cam: cam.map(x => Object.assign(x, { d: E(x.d) })), dat };
}
module.exports = { compactarBarco };

// uso directo: node lib/compactar_barco.js  → rehace todos los barcos/<id>.json desde <id>.raw.json
if (require.main === module) {
  const dir = process.argv[2] || 'barcos'; let n = 0;
  for (const f of fs.readdirSync(dir).filter(f => /^\d+\.raw\.json$/.test(f))) {
    const id = +f.split('.')[0], viejo = (() => { try { return JSON.parse(fs.readFileSync(path.join(dir, id + '.json'), 'utf8')); } catch { return {}; } })();
    const raw = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    fs.writeFileSync(path.join(dir, id + '.json'), JSON.stringify(compactarBarco({ id, fecha: viejo.fecha || new Date().toISOString(), raw }, dir))); n++;
  }
  console.log('rearmados', n);
}
