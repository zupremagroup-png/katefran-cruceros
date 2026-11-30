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
  sh('git add -A cola vivo barcos datos/estado.json datos/sesion.enc');
  if (!/nothing to commit/.test(sh(`git commit -q -m "${msg}"`))) {
    for (let i = 0; i < 4; i++) { const r = sh('git pull --rebase --autostash -q -X ours && git push -q'); if (!/^ERROR/.test(r)) return true; sh('git rebase --abort'); }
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
    // ventanas emergentes (avisos, promociones, cookies) que pueden tapar la pestaña «Cruceros»: se cierran antes de hacer clic
    const cerrarEmergentes = async () => { await p.keyboard.press('Escape').catch(() => {}); await p.evaluate(() => {
      for (const m of document.querySelectorAll('.modal.show,[role=dialog],.swal2-container,#onetrust-banner-sdk')) {
        const b = [...m.querySelectorAll('button,a,.close,[aria-label]')].find(x => x.offsetParent && /^(×|x|cerrar|close|aceptar|accept|entendido|ok|continuar|no,? gracias|ahora no|m[aá]s tarde)$/i.test((x.innerText || x.getAttribute('aria-label') || '').trim()));
        if (b) b.click();
      } }).catch(() => {}); await p.waitForTimeout(800); };
    await cerrarEmergentes();
    const liOk = await clic(p, 'li.nav-item', '^\\s*Cruceros\\s*$'); await p.waitForTimeout(2500); await cerrarEmergentes();
    const btnOk = await p.evaluate(() => [...document.querySelectorAll('button')].some(x => /^ *Buscar( Cruceros)? *$/i.test(x.innerText) && x.offsetParent)).catch(() => false);
    // diagnóstico sin datos personales: solo etiquetas cortas de pestañas, botones y ventanas visibles
    const vista = await p.evaluate(() => ({ pestanas: [...document.querySelectorAll('li.nav-item')].filter(x => x.offsetParent).map(x => x.innerText.trim()).filter(t => t && t.length < 25).slice(0, 15),
      botones: [...document.querySelectorAll('button')].filter(x => x.offsetParent).map(x => x.innerText.trim()).filter(t => t && t.length < 30 && !/\d{3,}/.test(t)).slice(0, 25),
      ventanas: [...document.querySelectorAll('.modal.show,[role=dialog]')].filter(x => x.offsetParent).length })).catch(() => ({}));
    const [nueva] = await (async () => {
      // panel «Cruceros» (#cruises): se activa y se pulsa su botón «Buscar Cruceros» (#SearchBTN) → la página genera cust_token y abre cruceros
      await p.evaluate(() => { document.querySelectorAll('a[aria-controls="cruises"]').forEach(a => a.click());
        const pane = document.querySelector('#cruises'); if (pane && !pane.offsetParent) { document.querySelectorAll('.tab-pane.active').forEach(x => x.classList.remove('active', 'show')); pane.classList.add('active', 'show'); } }).catch(() => {});
      await p.waitForTimeout(2000);
      global.RED = []; const onReq = r => { if (!/\.(png|jpe?g|svg|gif|woff2?|css)(\?|$)/i.test(r.url())) RED.push(r.method() + ' ' + r.url().replace(/[?#].*$/, '')); };
      const onCon = m => { if (m.type() === 'error') RED.push('CONSOLA ' + m.text().slice(0, 160)); };
      const onPop = d => { RED.push('DIALOGO ' + d.type() + ' ' + d.message().slice(0, 120)); d.dismiss().catch(() => {}); };
      const onRes = async r => { if (/jwtEncryption/i.test(r.url())) { let t = ''; try { t = await r.text(); } catch {}
        let info = 'RESPUESTA ' + r.status() + ' largo ' + t.length; try { const j = JSON.parse(t); info += ' claves ' + Object.keys(j).join(',') + ' ' + JSON.stringify(Object.fromEntries(Object.entries(j).filter(([k, v]) => typeof v !== 'string' || v.length < 60))).slice(0, 200); } catch { info += ' texto ' + t.replace(/\s+/g, ' ').replace(/[A-Za-z0-9_-]{30,}/g, '[largo]').slice(0, 200); }
        RED.push(info); } };
      p.on('response', onRes); setTimeout(() => p.off('response', onRes), 45000);
      p.on('request', onReq); p.on('console', onCon); p.on('dialog', onPop); setTimeout(() => { p.off('request', onReq); p.off('console', onCon); p.off('dialog', onPop); }, 45000);
      const [nv] = await Promise.all([ctx.waitForEvent('page', { timeout: 40000 }).catch(() => null),
        p.evaluate(() => { const b = document.getElementById('SearchBTN') || [...document.querySelectorAll('#cruises button')].find(x => /Buscar/i.test(x.innerText)); if (b) b.click(); return !!b; }).catch(() => false)]);
      if (!nv) await p.waitForURL(/cruise\.traveladvantage\.com/i, { timeout: 30000 }).catch(() => {}); return [nv]; })();
    c = nueva || p; await c.waitForLoadState('networkidle', { timeout: 90000 }).catch(() => {});
    const diagP = { fecha: new Date().toISOString(), url: c.url().replace(/\?.*$/, ''), titulo: (await c.title().catch(() => '')).slice(0, 80), nueva: !!nueva, liOk, btnOk, vista, red: (global.RED || []).slice(0, 40),
      panel: await p.evaluate(() => { const pane = document.querySelector('#cruises'); if (!pane) return 'sin #cruises';
        return { activo: pane.className.slice(0, 60), visible: !!pane.offsetParent, controles: [...pane.querySelectorAll('button,a,input,select')].map(x => x.tagName + ':' + (x.type || '') + ':' + (x.id || x.name || '') + ':' + (x.innerText || x.value || '').trim().slice(0, 25)).slice(0, 15) }; }).catch(e => 'err ' + e.message),
      codigo: await p.evaluate(async () => { const out = [];
        for (const sc of document.querySelectorAll('script')) { const t = sc.textContent || ''; let k = t.indexOf('cust_token'); while (k >= 0 && out.length < 4) { out.push(t.slice(Math.max(0, k - 400), k + 300).replace(/\s+/g, ' ')); k = t.indexOf('cust_token', k + 300); } }
        if (!out.length) for (const sc of [...document.querySelectorAll('script[src]')].slice(0, 40)) { try { const t = await (await fetch(sc.src)).text(); const k = t.indexOf('cust_token'); if (k >= 0) { out.push(sc.src.replace(/[?].*$/, '') + ' :: ' + t.slice(Math.max(0, k - 500), k + 300).replace(/\s+/g, ' ')); if (out.length >= 3) break; } } catch {} }
        return out; }).catch(e => ['err ' + e.message]),
      sso: await p.evaluate(() => { const f = document.querySelector('form[action*="customer-sso/login"]'); if (!f) return null;
        return { metodo: f.method, target: f.target, campos: [...f.elements].map(i => (i.name || i.id || i.tagName) + ':' + i.type + ':' + (i.value ? 'con valor (' + i.value.length + ')' : 'vacío')).slice(0, 15),
          visible: !!f.offsetParent, padre: (f.parentElement && (f.parentElement.id || f.parentElement.className) || '').toString().slice(0, 60) }; }).catch(() => null),
      liCruceros: await p.evaluate(() => { const li = [...document.querySelectorAll('li.nav-item')].find(x => /^\s*Cruceros\s*$/i.test(x.innerText)); if (!li) return null;
        return li.outerHTML.replace(/[?][^"']*/g, '').replace(/\s+/g, ' ').slice(0, 400); }).catch(() => null),
      textoCrucero: await p.evaluate(() => [...document.querySelectorAll('button,a,h2,h3,h4,label,span')].filter(x => x.offsetParent && /crucer|cruise/i.test(x.innerText) && x.innerText.length < 40).map(x => x.tagName + ':' + x.innerText.trim()).slice(0, 12)).catch(() => []),
      paginas: ctx.pages().map(x => x.url().replace(/\?.*$/, '')),
      enlaces: await p.evaluate(() => [...document.querySelectorAll('a[href*="cruise"],form[action*="cruise"],[onclick*="cruise"],[data-url*="cruise"]')].slice(0, 8).map(e => (e.tagName + ' ' + (e.getAttribute('href') || e.getAttribute('action') || e.getAttribute('data-url') || (e.getAttribute('onclick') || '').slice(0, 80))).replace(/[?#].*$/, ''))).catch(() => []),
      boton: await p.evaluate(() => { const x = [...document.querySelectorAll('button')].find(b => /^ *Buscar( Cruceros)? *$/i.test(b.innerText) && b.offsetParent); if (!x) return null; const fm = x.closest('form');
        return { tipo: x.type, id: x.id, clase: (x.className || '').slice(0, 80), onclick: (x.getAttribute('onclick') || '').slice(0, 80), form: fm ? ((fm.getAttribute('action') || '').replace(/[?#].*$/, '') + ' ' + (fm.id || '')) : '', campos: fm ? [...fm.querySelectorAll('input,select')].filter(i => i.offsetParent).map(i => i.type + ':' + (i.name || i.id || '').slice(-30) + (i.required ? '*' : '')).slice(0, 12) : [] }; }).catch(() => null) };
    log('pestaña de cruceros:', diagP.url, '|', diagP.titulo); try { fs.mkdirSync('vivo', { recursive: true }); fs.writeFileSync('vivo/_pestana.json', JSON.stringify(diagP)); } catch {}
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
      if (!r || !r.gran) return fin({ error: 'SIN_TOTAL', precio: r && r.precio, totales: r && r.totales, pistas: r && r.pistas, pagina: r && r.url, bloqueOpc: r && r.bloqueOpc });
      // casillas de complementos sin precio (Norwegian): probar cada una (marcar → nuevo Gran total → desmarcar); máx. ~2 min
      let opc = null;
      try {
        const lista = await pg.evaluate(() => taComp.opciones());
        if (lista && lista.length && !(r.secciones || []).length) {
          opc = []; const base = r.gran, tope = Date.now() + 150000;
          const esperarGran = async (cond) => { for (let k = 0; k < 12; k++) { await dormir(2000); const x = await pg.evaluate(() => taComp.ocupado() ? null : taComp.leer().gran).catch(() => null); if (x && cond(x)) return x; } return null; };
          for (const o of lista.slice(0, 8)) {
            if (o.bloq || Date.now() > tope) { opc.push(Object.assign(o, { con: null })); continue; }
            await pg.evaluate(i => taComp.tocarOpcion(i), o.i);
            const g2 = await esperarGran(x => Math.abs(x - base) > 0.5);
            await pg.evaluate(i => taComp.tocarOpcion(i), o.i);
            const g3 = await esperarGran(x => Math.abs(x - base) <= 0.5);
            opc.push(Object.assign(o, { con: g2, volvio: !!g3 }));
            if (!g3) break;   // si no volvió al total original, no se sigue tocando
          }
          marca('opciones');
        }
      } catch (x) { log('opciones', x.message.slice(0, 80)); }
      const prepF = await pg.evaluate(() => taComp.prepForm()).catch(() => null);
      return fin({ opciones: opc, prepForm: prepF, tarifa: e.nombre, totTA: e.totTA, cabina: cab, gran: r.gran, precio: r.precio, pagos: r.pagos, pistas: r.pistas, prepago: r.prepago, propMontos: r.propMontos, bloqueOpc: r.bloqueOpc, secciones: r.secciones });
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

  // ==== INFORMACIÓN DEL BARCO (contenido público de la naviera) → barcos/<shipId>.json ====
  // La ventana del barco solo se abre desde una tarjeta de resultados: se cambia la respuesta de la búsqueda por un
  // crucero de ese barco (tomado del catálogo) y se abre su ventana «Información del crucero». Un barco por vuelta libre.
  fs.mkdirSync('barcos', { recursive: true });
  let PORBARCO = null;
  function porBarco() {
    if (PORBARCO) return PORBARCO; PORBARCO = new Map();
    try { const zl = require('zlib'); for (const x of JSON.parse(zl.gunzipSync(fs.readFileSync('datos/catalogo.json.gz')))) { const id = x.ship && x.ship.id; if (id && !PORBARCO.has(id)) PORBARCO.set(id, x); } }
    catch (e) { log('barcos: sin catálogo local', e.message.slice(0, 80)); }
    return PORBARCO;
  }
  const LEER_PANEL = () => {
    const m = [...document.querySelectorAll('.modal.show')].pop(); if (!m) return null;
    const T = x => (x && x.innerText || '').replace(/\s+/g, ' ').trim();
    const pane = [...m.querySelectorAll('.tab-pane.active')].filter(p => p.offsetParent).pop() || m;
    const imgs = [...new Set([...pane.querySelectorAll('img')].map(i => (i.currentSrc || i.src || i.getAttribute('data-src') || '').replace(/\/\/content\//, '/content/')).filter(u => /odysol|content\/images/i.test(u) && !/logo_/i.test(u)))];
    const videos = [...pane.querySelectorAll('video,video source,iframe')].map(v => v.currentSrc || v.src || v.getAttribute('data-src') || '').filter(Boolean);
    const lis = [...pane.querySelectorAll('li')].map(T).filter(x => x.length > 3 && x.length < 320);
    const ps = [...pane.querySelectorAll('p,div')].filter(e => !e.querySelector('div,p,li,img,ul') && T(e).length > 120).map(T);
    // tarjetas: bloque con UNA imagen y su texto (Comida, Bares, Entretenimiento, camarotes…)
    const tarjetas = [];
    for (const im of pane.querySelectorAll('img')) {
      let e = im.parentElement; for (let k = 0; k < 5 && e && e !== pane; k++) { if (e.querySelectorAll('img').length > 1) break; if (T(e).length > 8) break; e = e.parentElement; }
      if (!e || e === pane || e.querySelectorAll('img').length > 1) continue;
      const tx = T(e); if (!tx) continue;
      tarjetas.push({ img: (im.currentSrc || im.src || '').replace(/\/\/content\//, '/content/'), tx: tx.replace(/\+\s*M[aá]s\s*$/i, '').slice(0, 600), alt: im.alt || '' });
    }
    return { imgs, videos, lis, ps, tarjetas, texto: T(pane).slice(0, 4000) };
  };
  async function leerBarco(shipId) {
    const rec = porBarco().get(shipId); if (!rec) return { error: 'SIN_CRUCERO' };
    const t0 = Date.now(), out = { id: shipId, fecha: new Date().toISOString() };
    const ruta = async route => { try { const r = await route.fetch(); const j = await r.json(); if (j && j.data) { j.data.list = [rec]; j.data.total = 1; } await route.fulfill({ response: r, json: j }); } catch { await route.continue().catch(() => {}); } };
    await c.route(/nitroapi\/v2\/cruise\?/, ruta);
    try {
      await c.reload({ waitUntil: 'networkidle', timeout: 90000 }).catch(() => {}); await dormir(3000);
      const ok = await c.evaluate(() => { const b = [...document.querySelectorAll('button,a')].find(x => /ver itinerario/i.test(x.getAttribute('title') || x.getAttribute('data-original-title') || x.getAttribute('aria-label') || '') && x.offsetParent); if (!b) return false; b.scrollIntoView({ block: 'center' }); b.click(); return true; });
      if (!ok) return Object.assign(out, { error: 'SIN_BOTON' });
      await dormir(5000);
      const modal = c.locator('.modal.show').last();
      const clic = async txt => { try { const el = modal.getByText(txt, { exact: true }).first(); await el.scrollIntoViewIfNeeded({ timeout: 5000 }); await el.click({ timeout: 8000 }); await dormir(3500); return true; } catch { return false; } };
      if (!(await clic('Información del crucero'))) return Object.assign(out, { error: 'SIN_PESTANA' });
      await clic('Información del barco');
      const info = await c.evaluate(LEER_PANEL);
      const gal = (await clic('Galería')) ? await c.evaluate(LEER_PANEL) : null;
      const cam = (await clic('Camarotes')) ? await c.evaluate(LEER_PANEL) : null;
      const dat = (await clic('Datos del barco')) ? await c.evaluate(LEER_PANEL) : null;
      out.raw = { info, gal, cam, dat };
      out.ms = Date.now() - t0;
      return out;
    } catch (e) { return Object.assign(out, { error: e.message.slice(0, 120) }); }
    finally { await c.unroute(/nitroapi\/v2\/cruise\?/, ruta).catch(() => {}); await c.keyboard.press('Escape').catch(() => {});
      await c.reload({ waitUntil: 'networkidle', timeout: 90000 }).catch(() => {}); await c.evaluate(LIB).catch(() => {}); }
  }
  const { compactarBarco } = require('./lib/compactar_barco');
  const SALTAR = new Set(); let sinBoton = 0, pausaBarcos = false;
  async function siguienteBarco() {
    if (pausaBarcos) return false;
    const ids = [...porBarco().keys()].filter(id => !SALTAR.has(id) && !fs.existsSync(path.join('barcos', id + '.raw.json')) && !fs.existsSync(path.join('barcos', id + '.err')));
    if (!ids.length) return false;
    const id = ids[0]; let o = await leerBarco(id);
    // SIN_BOTON casi siempre es la pestaña de búsqueda caída (no el barco): se reabre y se reintenta; nunca se marca .err por eso
    if (o.error === 'SIN_BOTON') { log('barco', id, 'sin botón: reabriendo búsqueda'); if (await abrir()) o = await leerBarco(id); }
    if (o.error === 'SIN_BOTON') { SALTAR.add(id); if (++sinBoton >= 3) { pausaBarcos = true; log('barcos: en pausa este turno (3 sin botón seguidos)'); } return true; }
    sinBoton = 0;
    if (o.error || !o.raw || !o.raw.info) { fs.writeFileSync(path.join('barcos', id + '.err'), JSON.stringify({ error: o.error || 'SIN_DATOS', fecha: new Date().toISOString() })); log('barco', id, 'error', o.error); }
    else { fs.writeFileSync(path.join('barcos', id + '.json'), JSON.stringify(compactarBarco(o))); fs.writeFileSync(path.join('barcos', id + '.raw.json'), JSON.stringify(o.raw)); log('barco', id, 'ok', o.ms + ' ms'); }
    return true;
  }

  if (!(await abrir())) { log('sesión: CERRADA'); estado('CERRADA'); subir('Trabajador: sesión cerrada'); await b.close(); process.exit(2); }
  log('sesión: ACTIVA · trabajando hasta', new Date(FIN).toISOString());
  await guardar(); estado('ACTIVA'); subir('Trabajador: inicio');
  let ultGuardado = Date.now(), ultLatido = Date.now(), hechos = 0, barcosHechos = 0;

  while (Date.now() < FIN - 4 * 60e3) {
    sh('git pull --rebase --autostash -q -X ours');
    if (huella() !== HUELLA) { log('código nuevo publicado: cierro el turno para que arranque el siguiente'); break; }
    if (fs.existsSync('cola/barcodiag.json')) {
      const r = await barcoDiag(); fs.writeFileSync('vivo/barcodiag.json', JSON.stringify(r, null, 1)); fs.unlinkSync('cola/barcodiag.json');
      log('diagnóstico del barco', r.error || 'ok', r.ms + ' ms'); subir('Diagnóstico ventana del barco');
    }
    const ped = fs.readdirSync('cola').filter(f => /^\d{4,9}-[1-8](-x[A-Za-z0-9]{1,8}-\d{1,2})?\.json$/.test(f));
    if (ped.length) {
      for (const f of ped.slice(0, 6)) {
        const pz = f.replace('.json', '').split('-'), pid = +pz[0], a = +pz[1];
        const t = Date.now(); let r = pz[2] ? await complementos(pid, a, pz[2].slice(1), +pz[3]) : await cotizar(pid, a);
        if (r.error === 'SESION_CERRADA') { estado('CERRADA'); fs.unlinkSync(path.join('cola', f)); subir('Trabajador: sesión cerrada'); await b.close(); process.exit(2); }
        r.fecha = r.fecha || new Date().toISOString();   // también en errores: la web sabe que ya se validó
        // ⛔ barrera de privacidad: nada que parezca lista o datos de pasajeros llega al repositorio público
        if (/Select passenger|Add new profile|Seleccionar pasajero|pasaporte|passport|fecha de nacimiento|date of birth/i.test(JSON.stringify(r))) {
          for (const k of ['prepago', 'bloqueOpc', 'pistas', 'totales', 'pagos', 'precio']) delete r[k];
          if (/Select passenger|Add new profile|Seleccionar pasajero|pasaporte|passport|fecha de nacimiento|date of birth/i.test(JSON.stringify(r))) r = { pid: r.pid, adultos: r.adultos, error: 'PRIVACIDAD', fecha: new Date().toISOString() };
          log('privacidad: se limpiaron campos de', f);
        }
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
    // tiempo libre (sin pedidos en cola): leer la información de un barco más; se sube cada 5 barcos
    if (!fs.readdirSync('cola').some(f => f.endsWith('.json')) && Date.now() < FIN - 10 * 60e3) {
      const hubo = await siguienteBarco().catch(e => { log('barco error', e.message); return false; });
      if (hubo && (++barcosHechos % 5 === 0)) subir('Barcos: información (' + fs.readdirSync('barcos').filter(f => /^\d+\.json$/.test(f)).length + ')');
      if (hubo) continue;
    }
    await dormir(3000);
  }
  subir('Barcos: información (' + fs.readdirSync('barcos').filter(f => /^\d+\.json$/.test(f)).length + ')');
  await guardar(); estado('PAUSA'); subir(`Trabajador: fin de turno (${hechos} cotizaciones)`);
  log('fin de turno ·', hechos, 'cotizaciones'); await b.close();
})().catch(e => { console.log('ERROR', e.message); process.exit(1); });
