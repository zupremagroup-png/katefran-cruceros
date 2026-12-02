// CATÁLOGO DIARIO DE CRUCEROS (Travel Advantage) — corre en GitHub con la sesión cifrada de Francisco
// Uso: node scripts/ta_prueba_sesion.js <sesion.json> [carpeta_salida]
//  - imprime ACTIVA/CERRADA y n.º de itinerarios; guarda la sesión renovada en el mismo archivo
//  - una vez al día (si el catálogo tiene más de 20 h) guarda en <carpeta_salida>:
//      catalogo.json.gz  todos los itinerarios con sus salidas y precios (sin impuestos)
//      maestros.json     nombres de navieras, barcos, puertos y destinos (respuesta pública master/allswift)
const { chromium } = require('playwright'); const fs = require('fs'); const path = require('path'); const zlib = require('zlib');
(async () => {
  const f = process.argv[2], dir = process.argv[3] || ''; if (dir) fs.mkdirSync(dir, { recursive: true });
  const b = await chromium.launch();
  const ctx = await b.newContext({ storageState: f, viewport: { width: 1500, height: 950 }, locale: 'es-PE' });
  const p = await ctx.newPage();
  await p.goto('https://www.traveladvantage.com/home', { waitUntil: 'networkidle', timeout: 90000 });
  const ok = /Puntos de Lealtad|Desconectarse/i.test(await p.evaluate(() => document.body.innerText));
  console.log(new Date().toISOString(), 'sesión:', ok ? 'ACTIVA' : 'CERRADA', p.url());
  if (!ok) { await b.close(); return; }
  // ⛔ 2-dic-2026: con la membresía vencida la sesión sigue «abierta», pero TA manda a Facturación y no deja buscar cruceros (el catálogo quedó parado desde el 30-nov sin aviso)
  const vencida = /p=creditcard|\/billing/i.test(p.url()) || /membres[ií]a[^.]{0,40}(expir|venc)|membership[^.]{0,40}expired/i.test(await p.evaluate(() => document.body.innerText));
  console.log('membresía:', vencida ? 'VENCIDA' : 'OK');
  if (dir) fs.writeFileSync(path.join(dir, 'membresia.txt'), vencida ? 'VENCIDA' : 'OK');
  if (vencida) { await b.close(); return; }
  // TA cambia la sesión en cada uso: se guarda la renovada YA y otra vez al final (si algo falla, la próxima vuelta sigue viva)
  const guardar = async () => { try { fs.writeFileSync(f, JSON.stringify(await ctx.storageState())); } catch (e) { console.log('no se pudo guardar sesión', e.message); } };
  await guardar();
  process.on('uncaughtException', async e => { console.log('ERROR', e.message); await guardar(); process.exit(1); });
  const clic = async (pg, sel, rx) => { const xy = await pg.evaluate(([s, r]) => { const e = [...document.querySelectorAll(s)].find(x => new RegExp(r, 'i').test(x.innerText) && x.offsetParent); if (!e) return null; e.scrollIntoView({ block: 'center' }); const q = e.getBoundingClientRect(); return [q.x + q.width / 2, q.y + q.height / 2]; }, [sel, rx]); if (xy) await pg.mouse.click(xy[0], xy[1]); return !!xy; };
  const li = await clic(p, 'li.nav-item', '^\\s*Cruceros\\s*$'); await p.waitForTimeout(2500);
  let req = null, n = null; const red = {};
  ctx.on('request', r => { if (/nitroapi\/v2\/cruise\?/.test(r.url()) && !req) req = { url: r.url(), body: r.postData(), headers: r.headers() }; });
  ctx.on('response', async r => {
    const u = r.url();
    if (/nitroapi\/v2\/cruise\?/.test(u) && n === null) { try { n = (await r.json()).data.total; } catch { n = -1; } return; }
    // posibles fuentes de nombres (navieras, barcos, puertos, destinos): se guardan las respuestas JSON del motor de cruceros
    if (/cruise\.traveladvantage\.com/.test(u) && /json/i.test(r.headers()['content-type'] || '')) { try { const buf = await r.body(); let t = buf.toString('utf8'); if (t.includes('�')) t = buf.toString('latin1'); if (t.length > 200 && Object.keys(red).length < 60) red[u] = t.slice(0, 3e6); } catch {} }
  });
  const [nueva] = await (async () => {
      // panel «Cruceros» (#cruises): se activa y se pulsa su botón «Buscar Cruceros» (#SearchBTN) → la página genera cust_token y abre cruceros
      await p.evaluate(() => { document.querySelectorAll('a[aria-controls="cruises"]').forEach(a => a.click());
        const pane = document.querySelector('#cruises'); if (pane && !pane.offsetParent) { document.querySelectorAll('.tab-pane.active').forEach(x => x.classList.remove('active', 'show')); pane.classList.add('active', 'show'); } }).catch(() => {});
      await p.waitForTimeout(2000);
      const [nv] = await Promise.all([ctx.waitForEvent('page', { timeout: 40000 }).catch(() => null),
        p.evaluate(() => { const b = document.getElementById('SearchBTN') || [...document.querySelectorAll('#cruises button')].find(x => /Buscar/i.test(x.innerText)); if (b) b.click(); return !!b; }).catch(() => false)]);
      if (!nv) await p.waitForURL(/cruise\.traveladvantage\.com/i, { timeout: 30000 }).catch(() => {}); return [nv]; })();
  const c = nueva || p;
  await c.waitForLoadState('networkidle', { timeout: 90000 }).catch(() => {}); await c.waitForTimeout(6000);
  console.log('pestaña', li, '| itinerarios:', n);

  const catF = dir && path.join(dir, 'catalogo.json.gz'), metaF = dir && path.join(dir, 'catalogo.meta.json');
  let meta = {}; try { meta = JSON.parse(fs.readFileSync(metaF, 'utf8')); } catch {}
  // edad por la FECHA del catálogo (meta), no por la fecha del archivo (se descarga al empezar cada turno)
  const edadH = meta.fecha ? (Date.now() - Date.parse(meta.fecha)) / 3600e3 : 999;
  const viejo = !catF || !fs.existsSync(catF) || edadH > 11 || !(meta.n >= (meta.total || 1) * 0.97);
  const maeF = dir && path.join(dir, 'maestros.json');
  const sinNombres = !maeF || !fs.existsSync(maeF) || fs.statSync(maeF).size < 5000;
  if (dir && req && (viejo || sinNombres)) {
    // nombres de navieras, barcos, destinos y puertos: SOLO la respuesta pública «master/allswift» (repo público: nada de la cuenta)
    const pub = {}; for (const u of Object.keys(red)) if (/nitroapi\/v2\/master\/allswift/.test(u)) pub[u.split('?')[0]] = red[u];
    fs.writeFileSync(maeF, JSON.stringify({ red: pub }));
    console.log('maestros:', Object.keys(pub).length ? 'nombres guardados' : 'sin nombres');
  }
  if (dir && req && viejo) {
    // catálogo: máx. 50 por página y 10.000 por consulta → se parte por MES de salida (cada mes < 10.000) y se juntan las salidas
    const h = Object.fromEntries(Object.entries(req.headers).filter(([k]) => !/^(cookie|host|content-length|connection|origin|referer|sec-|user-agent|accept-encoding)/i.test(k)));
    const MES = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
    const fmt = d => String(d.getUTCDate()).padStart(2, '0') + '-' + MES[d.getUTCMonth()] + '-' + d.getUTCFullYear();
    const cuerpo = (desde, hasta) => { const b = JSON.parse(req.body); const r = { from: fmt(desde) }; if (hasta) r.to = fmt(hasta);
      b.filters = b.filters.map(x => x && x.key === 'departureDateTime' ? { key: 'departureDateTime', ranges: [r] } : x); return JSON.stringify(b); };
    const pedir = async (body, pag) => { const u = req.url.replace(/pageSize=\d+/, 'pageSize=50').replace('fetchFacets=true', 'fetchFacets=false') + '&pageStart=' + pag;
      for (let k = 0; k < 3; k++) { const j = await c.evaluate(async ([u, body, h]) => { try { const r = await fetch(u, { method: 'POST', headers: h, body, credentials: 'include' }); return r.ok ? r.json() : { error: r.status }; } catch (e) { return { error: String(e) }; } }, [u, body, h]); if (!j.error) return j; await c.waitForTimeout(2000); }
      return { error: 'reintentos' }; };
    const vistos = new Map(); let total = n || 0, ignora = false;
    const juntar = x => { const id = x.uniqueItineraryId || x.code, y = vistos.get(id); if (!y) { vistos.set(id, x); return; }
      const ids = new Set((y.packages || []).map(p => p.id)); (x.packages || []).forEach(p => { if (!ids.has(p.id)) y.packages.push(p); }); };
    const hoy = new Date(); let ini = new Date(Date.UTC(hoy.getUTCFullYear(), hoy.getUTCMonth(), 1));
    for (let m = 0; m < 40; m++) {
      const fin = new Date(Date.UTC(ini.getUTCFullYear(), ini.getUTCMonth() + 1, 0));
      const body = cuerpo(ini < hoy ? hoy : ini, fin);
      const j0 = await pedir(body, 0);
      const t = j0.data && j0.data.total || 0;
      if (m === 0 && n && t >= n) { ignora = true; console.log('el filtro por fecha «to» no funciona (total', t, ')'); break; }
      if (t) { (j0.data.list || []).forEach(juntar);
        for (let pag = 1; pag * 50 < Math.min(t, 10000); pag++) { const j = await pedir(body, pag); if (!j.data || !j.data.list || !j.data.list.length) { console.log('corte', fmt(ini), pag, JSON.stringify(j).slice(0, 120)); break; } j.data.list.forEach(juntar); } }
      if (t > 10000) console.log('mes con más de 10.000:', fmt(ini), t);
      ini = new Date(Date.UTC(ini.getUTCFullYear(), ini.getUTCMonth() + 1, 1));
    }
    if (ignora) {   // respaldo: método anterior (orden asc/desc)
      for (let pag = 0; pag < 200; pag++) {
        const j = await pedir(req.body, pag);
        if (!j.data || !j.data.list || !j.data.list.length) break; j.data.list.forEach(juntar); if (vistos.size >= total) break;
      }
    }
    const lista = [...vistos.values()];
    const nSal = lista.reduce((a, x) => a + (x.packages || []).length, 0);
    fs.writeFileSync(catF, zlib.gzipSync(JSON.stringify(lista)));
    fs.writeFileSync(metaF, JSON.stringify({ fecha: new Date().toISOString(), n: lista.length, total, salidas: nSal }));
    console.log('catálogo:', lista.length, 'de', total, 'itinerarios |', nSal, 'salidas');

    // ITINERARIO DÍA POR DÍA (contenido público de la naviera, nada de la cuenta): caché acumulada en itinerarios.json.gz;
    // cada día solo se piden los itinerarios nuevos (máx. 35 min). Puertos: descripción una sola vez por puerto.
    const itF = path.join(dir, 'itinerarios.json.gz');
    let IT = { v: 2, it: {}, pu: {} }; try { IT = JSON.parse(zlib.gunzipSync(fs.readFileSync(itF))); } catch {}
    if (IT.v !== 2) IT = { v: 2, it: {}, pu: {} };   // v1 guardó los puertos sin nombre: se vuelve a pedir todo
    const hi = Object.fromEntries(Object.entries(h).filter(([k]) => !/^content-type$/i.test(k)));
    const faltan = [...new Set(lista.map(x => x.itinerary && x.itinerary.id).filter(Boolean))].filter(id => !IT.it[id]);
    const limite = Date.now() + 35 * 60e3; let hechos = 0, fallos = 0, muestra = false;
    console.log('itinerarios: en caché', Object.keys(IT.it).length, '| nuevos por pedir', faltan.length);
    for (let i = 0; i < faltan.length && Date.now() < limite; i += 8) {
      const lote = faltan.slice(i, i + 8);
      const rs = await c.evaluate(async ([ids, h]) => Promise.all(ids.map(async id => { try {
        const r = await fetch('/nitroapi/v2/cruise/itinerary/' + id, { headers: h, credentials: 'include' }); return [id, r.ok ? await r.json() : { error: r.status }]; } catch (e) { return [id, { error: String(e).slice(0, 80) }]; } })), [lote, hi]);
      for (const [id, j] of rs) {
        const d = j && (j.data || j), nodes = d && (d.nodes || (d.itinerary && d.itinerary.nodes));
        if (!muestra) { muestra = true; console.log('muestra itinerario', id, JSON.stringify(j).slice(0, 400)); }
        if (!Array.isArray(nodes)) { fallos++; continue; }
        // nodo: { port:{code}, description: nombre del puerto, longDescription: actividad del día (cruceros fluviales/tours), dayOffSet, arrivalTime, departureTime }
        IT.it[id] = nodes.map(n => { const pn = String(n.description || (n.port && (n.port.name || n.port.code)) || '').replace(/\s+/g, ' ').trim();
          const act = String(n.longDescription || '').replace(/<li>/gi, ' · ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').replace(/^ · /, '').trim();
          return [n.dayOffSet != null ? n.dayOffSet : (n.dayOffset != null ? n.dayOffset : 0), pn, n.arrivalTime || '', n.departureTime || '', act && act !== pn ? act.slice(0, 400) : '', (n.port && n.port.code) || ''];
        });
        hechos++;
      }
      if (fallos > 40 && !hechos) { console.log('itinerarios: la API no responde, se deja para mañana'); break; }
    }
    if (hechos) fs.writeFileSync(itF, zlib.gzipSync(JSON.stringify(IT)));
    console.log('itinerarios: nuevos', hechos, '| fallos', fallos, '| total en caché', Object.keys(IT.it).length, '| puertos con texto', Object.keys(IT.pu).length);
  }
  fs.writeFileSync(f, JSON.stringify(await ctx.storageState()));   // sesión renovada para la próxima
  await b.close();
})();
