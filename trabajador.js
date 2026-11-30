// TRABAJADOR DE CABINAS EN VIVO (Travel Advantage) — único dueño de la sesión mientras corre
// Uso: node trabajador.js <sesion.json>        (variables: FIN = epoch en segundos para terminar · TA_LLAVE = llave de cifrado)
//  - abre traveladvantage.com/home con la sesión de Francisco → Cruceros → Buscar (sesión de cruise.traveladvantage.com)
//  - cada pocos segundos trae del repo los pedidos cola/<pid>-<adultos>.json (los crea la web) y responde en vivo/<pid>-<adultos>.json
//  - guarda la sesión renovada (cifrada, compatible con «openssl enc -aes-256-cbc -pbkdf2») cada 10 min y al terminar
//  - datos/estado.json = latido (la web sabe si hay servicio). Nunca reserva ni escribe datos de pasajeros.
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path'), crypto = require('crypto'), { execSync } = require('child_process');
const SES = process.argv[2], FIN = (+process.env.FIN || (Date.now() / 1e3 + 3600)) * 1e3, LLAVE = process.env.TA_LLAVE || '';
const LIB = fs.readFileSync(path.join(__dirname, 'lib', 'ta_cabinas.js'), 'utf8');
const COMP = fs.readFileSync(path.join(__dirname, 'lib', 'ta_complementos.js'), 'utf8');
const sh = c => { try { return execSync(c, { stdio: ['ignore', 'pipe', 'pipe'] }).toString(); } catch (e) { return 'ERROR ' + (e.stderr || e.message).toString().slice(0, 200); } };
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
// si se publica código nuevo del trabajador, este turno termina ordenado y el siguiente arranca con el código nuevo
const huella = () => ['trabajador.js', 'catalogo.js', 'lib/ta_cabinas.js', 'lib/ta_complementos.js', '.github/workflows/trabajador.yml'].map(f => { try { return crypto.createHash('md5').update(fs.readFileSync(path.join(__dirname, f))).digest('hex'); } catch { return ''; } }).join('');
const HUELLA = huella();
const dormir = ms => new Promise(r => setTimeout(r, ms));

function cifrar(txt) {   // formato OpenSSL «Salted__» + pbkdf2-sha256 10000 iteraciones
  const sal = crypto.randomBytes(8), k = crypto.pbkdf2Sync(LLAVE, sal, 10000, 48, 'sha256');
  const c = crypto.createCipheriv('aes-256-cbc', k.subarray(0, 32), k.subarray(32));
  return Buffer.concat([Buffer.from('Salted__'), sal, c.update(txt), c.final()]);
}
function subir(msg) {
  sh('git add -A cola vivo datos/estado.json datos/sesion.enc');
  if (!/nothing to commit/.test(sh(`git commit -q -m "${msg}"`))) {
    for (let i = 0; i < 4; i++) { const r = sh('git pull --rebase -q -X ours && git push -q'); if (!/^ERROR/.test(r)) return true; sh('git rebase --abort'); }
    log('no se pudo subir', msg);
  }
  return false;
}

(async () => {
  const b = await chromium.launch();
  const ctx = await b.newContext({ storageState: SES, viewport: { width: 1500, height: 950 }, locale: 'es-PE' });
  const p = await ctx.newPage();
  const estado = (e) => fs.writeFileSync('datos/estado.json', JSON.stringify({ latido: new Date().toISOString(), sesion: e, fin: new Date(FIN).toISOString() }));
  const guardar = async () => { try { const st = JSON.stringify(await ctx.storageState()); fs.writeFileSync(SES, st); if (LLAVE) fs.writeFileSync('datos/sesion.enc', cifrar(st)); } catch (e) { log('no se pudo guardar sesión', e.message); } };
  const clic = async (pg, sel, rx) => { const xy = await pg.evaluate(([s, r]) => { const e = [...document.querySelectorAll(s)].find(x => new RegExp(r, 'i').test(x.innerText) && x.offsetParent); if (!e) return null; e.scrollIntoView({ block: 'center' }); const q = e.getBoundingClientRect(); return [q.x + q.width / 2, q.y + q.height / 2]; }, [sel, rx]); if (xy) await pg.mouse.click(xy[0], xy[1]); return !!xy; };

  let c = null;   // pestaña del planificador de cruceros (con sesión de cruise.traveladvantage.com)
  async function abrir() {
    await p.goto('https://www.traveladvantage.com/home', { waitUntil: 'networkidle', timeout: 90000 });
    const ok = /Puntos de Lealtad|Desconectarse/i.test(await p.evaluate(() => document.body.innerText));
    if (!ok) return false;
    if (c) { await c.close().catch(() => {}); c = null; }
    await clic(p, 'li.nav-item', '^\\s*Cruceros\\s*$'); await p.waitForTimeout(2500);
    const [nueva] = await Promise.all([ctx.waitForEvent('page', { timeout: 30000 }).catch(() => null), clic(p, 'button', 'Buscar Cruceros')]);
    c = nueva || p; await c.waitForLoadState('networkidle', { timeout: 90000 }).catch(() => {});
    await c.evaluate(LIB);
    return true;
  }
  async function cotizar(pid, a) {
    for (let k = 0; k < 2; k++) {
      const r = await c.evaluate(([pid, a]) => { if (!window.taCabinas) return { error: 'SIN_LECTOR' };
        return taCabinas.cotizar(pid, a, fetch, h => new DOMParser().parseFromString(h, 'text/html')).catch(e => ({ error: String(e).slice(0, 120) })); }, [pid, a])
        .catch(e => ({ error: 'PESTANA ' + e.message.slice(0, 80) }));
      if (r.noCategoria) return await cotizarNavegador(pid, a, r);   // Carnival, Celestyal…: la redirección necesita navegador
      if (!r.error || !/SESION|SIN_LECTOR|PESTANA/.test(r.error)) return r;
      log('reabriendo sesión de cruceros:', r.error);
      if (!(await abrir())) return { pid, adultos: a, error: 'SESION_CERRADA' };
    }
    return { pid, adultos: a, error: 'SESION' };
  }

  // segundo intento con navegador real: abre el detalle, espera category.aspx y lee las cabinas desde esa página
  async function cotizarNavegador(pid, a, previo) {
    const t0 = Date.now(), pg = await ctx.newPage(); pg.on('dialog', d => d.dismiss().catch(() => {}));
    await pg.route('**/*', r => ['image', 'media', 'font'].includes(r.request().resourceType()) ? r.abort() : r.continue());
    try {
      await pg.goto('https://cruise.traveladvantage.com' + (await c.evaluate(([p, n]) => taCabinas.urlDetalle(p, n), [pid, a])), { waitUntil: 'domcontentloaded', timeout: 90000 });
      const ok = await pg.waitForURL(/category\.aspx/i, { timeout: 60000 }).then(() => true).catch(() => false);
      if (/customer\/login/i.test(pg.url())) return { pid, adultos: a, error: 'SESION' };
      if (!ok) { const tx = await pg.evaluate(() => document.body.innerText.replace(/\s+/g, ' ').slice(0, 300)).catch(() => '');
        return Object.assign({}, previo, { noCategoria: undefined, via: 'navegador', url: pg.url().replace(/\?.*$/, ''), aviso: tx, ms: Date.now() - t0 }); }
      await pg.waitForLoadState('load', { timeout: 60000 }).catch(() => {});
      await pg.evaluate(LIB);
      const r = await pg.evaluate(([pid, a]) => taCabinas.desdeCategoria(document.documentElement.outerHTML, location.href, pid, a, fetch, h => new DOMParser().parseFromString(h, 'text/html')), [pid, a]);
      r.via = 'navegador'; return r;
    } catch (e) { return { pid, adultos: a, error: 'NAVEGADOR ' + e.message.slice(0, 80), ms: Date.now() - t0 }; }
    finally { await pg.close().catch(() => {}); }
  }

  // complementos y total final: categoría cod, tarifa ti → camarote Garantía → página de verificación (sin pasajeros, sin reservar)
  async function complementos(pid, a, cod, ti) {
    const t0 = Date.now(), pg = await ctx.newPage(); pg.on('dialog', d => d.dismiss().catch(() => {}));
    // para leer precios no hacen falta imágenes, videos ni fuentes: se bloquean y las páginas cargan mucho más rápido
    await pg.route('**/*', r => ['image', 'media', 'font'].includes(r.request().resourceType()) ? r.abort() : r.continue());
    const et = {}, marca = n => { et[n] = Math.round((Date.now() - t0) / 1000); };
    const fin = x => Object.assign({ pid, adultos: a, cod, ti, ms: Date.now() - t0, etapas: et, fecha: new Date().toISOString() }, x);
    try {
      await pg.goto('https://cruise.traveladvantage.com' + (await c.evaluate(([p, n]) => taCabinas.urlDetalle(p, n), [pid, a])), { waitUntil: 'domcontentloaded', timeout: 90000 });
      await pg.waitForURL(/category\.aspx/i, { timeout: 90000 }); await pg.waitForLoadState('load', { timeout: 90000 }).catch(() => {}); marca('categorias');
      if (/customer\/login/i.test(pg.url())) return fin({ error: 'SESION' });
      await pg.evaluate(COMP);
      const e = await pg.evaluate(([k, i]) => taComp.elegir(k, i), [cod, ti]).catch(x => ({ error: 'ELEGIR ' + x.message.slice(0, 60) }));
      if (e.error) return fin(e);
      await pg.waitForURL(/cabin\.aspx|checkout\.aspx/i, { timeout: 90000 }); marca('elegida');
      let cab = '';
      if (/cabin\.aspx/i.test(pg.url())) {
        await pg.waitForLoadState('load', { timeout: 90000 }).catch(() => {}); await pg.evaluate(COMP);
        const r = await pg.evaluate(() => taComp.cabina()); if (r.error) return fin(r); cab = r.cabina;
        await pg.waitForURL(/checkout\.aspx/i, { timeout: 120000 });
      }
      marca('checkout');
      let r = null, prev = null, iguales = 0;
      for (let k = 0; k < 45; k++) {
        await dormir(2000);
        r = await pg.evaluate(c2 => { if (!window.taComp) eval(c2); return taComp.leer(); }, COMP).catch(() => null);
        if (r && r.gran && r.secciones.length && !r.cargando) break;
        // navieras sin complementos (Royal, Norwegian, Celebrity…): total estable 3 lecturas seguidas = listo
        if (r && r.gran && !r.cargando) { iguales = prev === r.gran ? iguales + 1 : 0; prev = r.gran; if (iguales >= 3) break; }
      }
      marca('leido');
      if (!r || !r.gran) return fin({ error: 'SIN_TOTAL', precio: r && r.precio, totales: r && r.totales, pistas: r && r.pistas, pagina: r && r.url });
      return fin({ tarifa: e.nombre, totTA: e.totTA, cabina: cab, gran: r.gran, precio: r.precio, pagos: r.pagos, pistas: r.pistas, prepago: r.prepago, secciones: r.secciones });
    } catch (x) { return fin({ error: 'COMPLEMENTOS ' + x.message.slice(0, 80) }); }
    finally { await pg.close().catch(() => {}); }
  }

  // DIAGNÓSTICO de la ventana «Información del crucero» (contenido público del barco: galería, video, destacados, camarotes).
  // Solo lee la ventana del barco desde la lista de búsqueda; nunca páginas de reserva ni pasajeros.
  async function barcoDiag() {
    const t0 = Date.now(), red = [], out = { fecha: new Date().toISOString(), v: 2 };
    const oir = async r => { const u = r.url(); if (!/nitroapi|ship|gallery|deck|video/i.test(u) || red.length >= 40) return;
      let cuerpo = ''; if (/GetDetails/i.test(u)) { try { cuerpo = (await r.text()).slice(0, 600); } catch {} }
      red.push({ s: r.status(), u: u.slice(0, 200), cuerpo }); };
    c.on('response', oir);
    try {
      await c.reload({ waitUntil: 'networkidle', timeout: 90000 }).catch(() => {}); await dormir(4000);
      // botón «i» (Ver itinerario) de una tarjeta de barco de MAR (los fluviales tienen otra ventana)
      const bts = await c.evaluate(() => [...document.querySelectorAll('button,a')].filter(x => /ver itinerario/i.test(x.getAttribute('title') || x.getAttribute('data-original-title') || x.getAttribute('aria-label') || '') && x.offsetParent)
        .map((b, k) => { let e = b; for (let n = 0; n < 8 && e; n++) e = e.parentElement; return { k, tx: (e && e.innerText || '').replace(/\s+/g, ' ').slice(0, 160) }; }));
      out.tarjetas = bts.slice(0, 12);
      const elegido = (bts.find(x => /royal|celebrity|carnival|msc|norwegian|princess|costa|virgin/i.test(x.tx)) || bts[0]);
      if (!elegido) { out.error = 'SIN_BOTON'; return out; }
      out.elegido = elegido;
      await c.evaluate(k => { const b = [...document.querySelectorAll('button,a')].filter(x => /ver itinerario/i.test(x.getAttribute('title') || x.getAttribute('data-original-title') || x.getAttribute('aria-label') || '') && x.offsetParent)[k]; b.scrollIntoView({ block: 'center' }); b.click(); }, elegido.k);
      await dormir(6000);
      const modal = c.locator('.modal.show').last();
      const clicTexto = async (txt) => { try { const el = modal.getByText(txt, { exact: true }).first(); await el.scrollIntoViewIfNeeded({ timeout: 5000 }); await el.click({ timeout: 8000 }); await dormir(5000); return true; } catch (e) { return 'NO: ' + e.message.slice(0, 80); } };
      const volcar = () => c.evaluate(() => { const m = [...document.querySelectorAll('.modal.show')].pop() || document.body;
        const T = x => (x.innerText || '').replace(/\s+/g, ' ').trim();
        const pane = [...m.querySelectorAll('.tab-pane.active,.tab-pane.show')].pop() || m;
        return { titulo: T(m.querySelector('h1,h2,h3,h4,.modal-title') || m).slice(0, 80),
          activas: [...m.querySelectorAll('.active')].map(T).filter(x => x && x.length < 40).slice(0, 12),
          titulos: [...pane.querySelectorAll('h1,h2,h3,h4,h5,h6')].map(T).filter(Boolean).slice(0, 30),
          items: [...pane.querySelectorAll('li')].map(T).filter(x => x.length > 10 && x.length < 300).slice(0, 25),
          imgs: [...pane.querySelectorAll('img')].map(i => i.currentSrc || i.src || i.getAttribute('data-src') || '').filter(Boolean).slice(0, 80),
          fondos: [...pane.querySelectorAll('[style*="background"]')].map(e => (e.getAttribute('style').match(/url\(["']?([^"')]+)/) || [])[1]).filter(Boolean).slice(0, 40),
          videos: [...pane.querySelectorAll('video,video source,iframe')].map(v => v.currentSrc || v.src || v.getAttribute('data-src') || '').filter(Boolean).slice(0, 10),
          texto: T(pane).slice(0, 3000), html: pane.innerHTML.replace(/\s+/g, ' ').slice(0, 2500) }; });
      out.info_clic = await clicTexto('Información del crucero');
      out.informacion = await volcar();
      for (const [k, txt] of [['galeria', 'Galería'], ['camarotes', 'Camarotes'], ['datos', 'Datos del barco'], ['planos', 'Planos de cubierta']]) {
        out[k + '_clic'] = await clicTexto(txt); out[k] = await volcar();
      }
    } catch (e) { out.error = e.message.slice(0, 160); }
    finally { c.off('response', oir); out.red = red; out.ms = Date.now() - t0;
      await c.keyboard.press('Escape').catch(() => {}); await c.reload({ waitUntil: 'networkidle', timeout: 90000 }).catch(() => {}); await c.evaluate(LIB).catch(() => {}); }
    return out;
  }

  if (!(await abrir())) { log('sesión: CERRADA'); estado('CERRADA'); subir('Trabajador: sesión cerrada'); await b.close(); process.exit(2); }
  log('sesión: ACTIVA · trabajando hasta', new Date(FIN).toISOString());
  await guardar(); estado('ACTIVA'); subir('Trabajador: inicio');
  let ultGuardado = Date.now(), ultLatido = Date.now(), hechos = 0;

  while (Date.now() < FIN - 4 * 60e3) {
    sh('git pull --rebase -q -X ours');
    if (huella() !== HUELLA) { log('código nuevo publicado: cierro el turno para que arranque el siguiente'); break; }
    if (fs.existsSync('cola/barcodiag.json')) {
      const r = await barcoDiag(); fs.writeFileSync('vivo/barcodiag.json', JSON.stringify(r, null, 1)); fs.unlinkSync('cola/barcodiag.json');
      log('diagnóstico del barco', r.error || 'ok', r.ms + ' ms'); subir('Diagnóstico ventana del barco');
    }
    const ped = fs.readdirSync('cola').filter(f => /^\d{4,9}-[1-8](-x[A-Za-z0-9]{1,8}-\d{1,2})?\.json$/.test(f));
    if (ped.length) {
      for (const f of ped.slice(0, 6)) {
        const pz = f.replace('.json', '').split('-'), pid = +pz[0], a = +pz[1];
        const t = Date.now(); const r = pz[2] ? await complementos(pid, a, pz[2].slice(1), +pz[3]) : await cotizar(pid, a);
        if (r.error === 'SESION_CERRADA') { estado('CERRADA'); fs.unlinkSync(path.join('cola', f)); subir('Trabajador: sesión cerrada'); await b.close(); process.exit(2); }
        r.fecha = r.fecha || new Date().toISOString();   // también en errores: la web sabe que ya se validó
        fs.writeFileSync(path.join('vivo', f), JSON.stringify(r));
        fs.unlinkSync(path.join('cola', f)); hechos++;
        log('cotizado', f, r.error || (r.secciones ? r.secciones.length + ' secciones de complementos' : (r.categorias || []).length + ' categorías'), Math.round((Date.now() - t) / 1000) + ' s');
      }
      estado('ACTIVA'); ultLatido = Date.now();
      subir('Cabinas en vivo: ' + ped.slice(0, 6).join(' ').replace(/\.json/g, ''));
    }
    if (Date.now() - ultGuardado > 10 * 60e3) {   // mantener viva la sesión y guardarla renovada
      const vivo = await p.reload({ waitUntil: 'networkidle', timeout: 90000 }).then(() => p.evaluate(() => /Puntos de Lealtad|Desconectarse/i.test(document.body.innerText))).catch(() => false);
      if (!vivo && !(await abrir())) { estado('CERRADA'); subir('Trabajador: sesión cerrada'); await b.close(); process.exit(2); }
      await c.evaluate(u => fetch(u, { credentials: 'include' }).then(r => r.status), c.url()).catch(() => 0);
      await guardar(); ultGuardado = Date.now();
    }
    if (Date.now() - ultLatido > 5 * 60e3) { estado('ACTIVA'); ultLatido = Date.now(); subir('Latido'); }
    await dormir(3000);
  }
  await guardar(); estado('PAUSA'); subir(`Trabajador: fin de turno (${hechos} cotizaciones)`);
  log('fin de turno ·', hechos, 'cotizaciones'); await b.close();
})().catch(e => { console.log('ERROR', e.message); process.exit(1); });
