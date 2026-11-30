// Lector de cabinas de Travel Advantage (cruceros) — sin navegador, solo HTTP con la sesión de cruise.traveladvantage.com
// Cadena: details.aspx («Espere…», redirige con JS) → farecodes.aspx → category.aspx (1.ª pestaña)
//         + category.ashx?requestType=getcategorycontent por cada pestaña que falte (1 interior, 2 vista al mar, 3 balcón, 4 suite)
// Precios como residente de PERÚ (res=PE, regla del skill). Sin datos de pasajeros: solo edades genéricas (40).
// Funciona en el navegador (DOMParser) y en Node (pasar parseHTML de linkedom u otro parser como `parse`).
(function (raiz) {
  const TIPO = { 1: 'I', 2: 'O', 3: 'B', 4: 'S' };
  const T = e => (e && e.textContent || '').replace(/\s+/g, ' ').trim();
  const N = s => { const m = String(s || '').match(/\$\s?([\d,]+(?:\.\d+)?)/); return m ? parseFloat(m[1].replace(/,/g, '')) : null; };

  function urlDetalle(pid, adultos) {
    return '/web/cruises/details.aspx?source=swift&pid=' + pid + '&packageTourId=-1&siid=1035629&lang=4&p1=' + adultos +
      '&p2=' + Array(adultos).fill(40).join(',') + '&skipDetails=true&op=0,0,0,0,0,0,0,0,,,0,0&res=PE,,&tt=29&officeId=553';
  }

  // categorías de un documento (página completa o contenido de una pestaña)
  function leerItems(doc, tipo) {
    return [...doc.querySelectorAll('.category-item')].map(it => {
      const img = it.querySelector('.category-cabin-details-img img');
      const filas = [...it.querySelectorAll('.category-price-table-row')].filter(r => r.querySelector('strong.text-primary'));
      return {
        tipo, cod: T(it.querySelector('.category-code')), nom: T(it.querySelector('.category-cabin-title')),
        desc: T(it.querySelector('.ic-description')).slice(0, 600),
        disp: T(it.querySelector('.supplier-cabin-count')),
        img: img ? (img.getAttribute('src') || img.getAttribute('data-src') || '') : '',
        tarifas: filas.map(r => {
          const c = [...r.querySelectorAll(':scope > .category-price-table-cell')];
          const tx = T(r);
          const pp = N(T(c[0] && c[0].querySelector('strong.text-primary'))), cab = N(T(c[1] && c[1].querySelector('strong.text-primary')));
          const impPP = N(T(c[0] && c[0].querySelector('.cruise-tax-exclusive'))), impCab = N(T(c[1] && c[1].querySelector('.cruise-tax-exclusive')));
          const totTA = N((tx.match(/camarote\s*=\s*(\$\s?[\d,.]+)/) || [])[1]);
          return {
            nombre: T(r.querySelector('.rules-name-for-list-view')) || '',
            exp: T(r.querySelector('.dynamic-rule-experiences')).replace(/^Experiencia\s*/i, ''),
            pp, cab, impPP, impCab, totTA,
            // manda el «Tarifa total del camarote» de TA: ya ajusta tasas menores del 3.º/4.º pasajero (MSC)
            // y cargos extra que no salen en «Excludes taxes» (Norwegian). Si no viene, cabina + impuestos.
            total: totTA || Math.round(((cab || 0) + (impCab || 0)) * 100) / 100,
            propinas: /incluyen propinas/i.test(tx),
            noReembolsable: /No reembolsable/i.test(tx),
          };
        }).filter(t => t.cab),
      };
    }).filter(c => c.tarifas.length);
  }

  // cotización completa de una salida para N adultos. fetchFn(url, opts) → {url, text()}; parse(html) → Document
  async function cotizar(pid, adultos, fetchFn, parse, base) {
    base = base || 'https://cruise.traveladvantage.com';
    const t0 = Date.now();
    let u = base + urlDetalle(pid, adultos), html = '', fin = '';
    for (let i = 0; i < 8; i++) {
      const r = await fetchFn(u, { credentials: 'include' });
      html = await r.text(); fin = r.url || u;
      if (/customer\/login/i.test(fin)) return { pid, adultos, error: 'SESION' };
      const m = html.match(/location\.replace\('([^']+)'\)/);
      if (/category\.aspx/i.test(fin) || !m) break;
      u = new URL(m[1].replace(/&amp;/g, '&'), fin).href;
    }
    if (!/category\.aspx/i.test(fin)) {
      const err = (T(parse(html).body).match(/Error[^.]{0,160}/) || [''])[0];
      return { pid, adultos, error: err || 'SIN_CATEGORIAS', noCategoria: true, ms: Date.now() - t0 };
    }
    return desdeCategoria(html, fin, pid, adultos, fetchFn, parse, base, t0);
  }

  // lee la página category.aspx ya cargada (por fetch o por un navegador real: Carnival y Celestyal necesitan navegador)
  async function desdeCategoria(html, fin, pid, adultos, fetchFn, parse, base, t0) {
    base = base || 'https://cruise.traveladvantage.com'; t0 = t0 || Date.now();
    const doc = parse(html);
    const pest = {}; const re = /"(\d)"\s*:\s*\{\s*lowestCategory:\s*'([^']*)',\s*categoryTotalCount:\s*'(\d+)'/g; let m;
    while ((m = re.exec(html))) pest[m[1]] = [m[2], m[3]];
    const brnEl = doc.getElementById('brn'), brn = brnEl ? brnEl.getAttribute('value') : '';
    // pestaña ya cargada = la que trae ítems en la página
    let cats = [];
    const cargada = Object.keys(pest).find(k => doc.querySelector('#category_price_content_' + k + ' .category-item, #accordion_category_' + k + ' .category-item'));
    for (const k of Object.keys(pest)) {
      if (k === cargada) { cats = cats.concat(leerItems(doc, TIPO[k])); continue; }
      if (pest[k][1] === '0') continue;   // pestaña sin categorías para esta ocupación
      const q = base + '/web/cruises/category.ashx?requestType=getcategorycontent&selectedcategoryid=' + k +
        '&lowestprice=' + pest[k][0] + '&totalcount=' + pest[k][1] + '&brn=' + brn;
      const r = await fetchFn(q, { method: 'POST', credentials: 'include', referrer: fin,
        headers: { 'content-type': 'application/json;charset=UTF-8', 'x-requested-with': 'XMLHttpRequest', referer: fin } });
      const x = await r.text();
      if (x === 'SESSION_EXPIRED') return { pid, adultos, error: 'SESION' };
      cats = cats.concat(leerItems(parse(x), TIPO[k]));
    }
    if (!cargada) cats = leerItems(doc, '?').concat(cats);
    const pagTx = T(doc.body);
    return {
      pid, adultos, ms: Date.now() - t0, fecha: new Date().toISOString(),
      propinasIncluidas: /incluyen propinas/i.test(pagTx),
      categorias: cats,
      // sin categorías: pistas para revisar (pestañas que anuncia TA, ítems en la página, aviso visible)
      diag: cats.length ? undefined : { pest, items: doc.querySelectorAll('.category-item').length,
        aviso: (pagTx.match(/(no (hay|existen|se encontr)[^.]{0,140}|sold out[^.]{0,80}|agotad[^.]{0,80}|not available[^.]{0,80})/i) || [''])[0] },
    };
  }

  const api = { cotizar, desdeCategoria, leerItems, urlDetalle };
  if (typeof module !== 'undefined' && module.exports) module.exports = api; else raiz.taCabinas = api;
})(typeof window !== 'undefined' ? window : globalThis);
