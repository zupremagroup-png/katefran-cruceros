// Complementos y total final de Travel Advantage — se ejecuta DENTRO de la página de TA (navegador del trabajador)
// Camino (igual que una persona, sin datos de pasajeros, sin reservar ni pagar):
//   category.aspx → elegir(cod, ti) = «Reservar ahora» de esa tarifa → cabin.aspx → cabina() = camarote «Garantía» (o el primero)
//   → checkout.aspx («cotizamos con la naviera») → leer() = Detalles del precio + tablas de Complementos opcionales
// NUNCA lee la sección de pasajeros (la cuenta tiene pasajeros guardados): solo el texto entre «Detalles del precio» y «Calendario».
(function (raiz) {
  const T = e => (e && e.textContent || '').replace(/\s+/g, ' ').trim();
  const N = s => { const m = String(s || '').match(/(\(?)\$\s?([\d,]+(?:\.\d+)?)/); if (!m) return null; const v = parseFloat(m[2].replace(/,/g, '')); return m[1] ? -v : v; };

  function filas(it) { return [...it.querySelectorAll('.category-price-table-row')].filter(r => r.querySelector('strong.text-primary')); }

  // en category.aspx: busca la categoría (cargando su pestaña si hace falta) y pulsa la tarifa número ti
  async function elegir(cod, ti) {
    const buscar = d => [...d.querySelectorAll('.category-item')].find(x => T(x.querySelector('.category-code')) === cod);
    let it = buscar(document);
    if (!it) {
      const html = document.documentElement.innerHTML, pest = {}, re = /"(\d)"\s*:\s*\{\s*lowestCategory:\s*'([^']*)',\s*categoryTotalCount:\s*'(\d+)'/g; let m;
      while ((m = re.exec(html))) pest[m[1]] = [m[2], m[3]];
      const oc = window.odyUI && window.odyUI.cruiseCategoryContent;
      if (oc) for (const k in oc) pest[k] = [oc[k].lowestCategory, oc[k].categoryTotalCount];
      const brn = (document.getElementById('brn') || {}).value || '';
      for (const k of Object.keys(pest)) {
        if (pest[k][1] === '0') continue;
        const r = await fetch('/web/cruises/category.ashx?requestType=getcategorycontent&selectedcategoryid=' + k + '&lowestprice=' + pest[k][0] + '&totalcount=' + pest[k][1] + '&brn=' + brn,
          { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json;charset=UTF-8', 'x-requested-with': 'XMLHttpRequest' } });
        const d = new DOMParser().parseFromString(await r.text(), 'text/html');
        it = buscar(d); if (it) break;
      }
    }
    if (!it) return { error: 'CATEGORIA' };
    const f = filas(it)[ti] || filas(it)[0];
    const a = f && f.querySelector('a[href*="SelectCategory"]');
    if (!a) return { error: 'TARIFA' };
    const args = [...a.getAttribute('href').matchAll(/'([^']*)'/g)].map(x => x[1]);
    window.SelectCategory_check(args[0], args[1], args[2], args[3], args[4], true, args[5] || 'false');
    const tx = T(f);   // «Tarifa total del camarote» = con impuestos de puerto (la página de pago NO los suma)
    return { ok: 1, nombre: T(f.querySelector('.rules-name-for-list-view')), totTA: N((tx.match(/camarote\s*=?\s*(\$\s?[\d,.]+)/) || [])[1]) };
  }

  // en cabin.aspx: camarote «Garantía» si existe (no toma un camarote específico); si no, el primero de la lista
  function cabina() {
    const os = [...document.querySelectorAll('[onclick*="SelectStateroom("]')].map(e => (e.getAttribute('onclick').match(/SelectStateroom\(\s*'([^']*)'/) || [])[1]).filter(Boolean);
    const n = os.find(x => /^GUA/i.test(x)) || os[0];
    if (!n) return { error: 'SIN_CAMAROTE' };
    window.SelectStateroom_final(n, '');
    return { ok: 1, cabina: /^GUA/i.test(n) ? 'Garantía' : n };
  }

  // en checkout.aspx: detalle del precio + complementos (precio por persona y total, incluido o no, marcado por defecto)
  function leer() {
    const tx = document.body.innerText.replace(/[ \t ]+/g, ' ');
    const i = tx.indexOf('Detalles del precio'), j = tx.indexOf('Calendario de pagos', i);
    const precio = [];
    if (i >= 0 && j > i) for (const l of tx.slice(i + 19, j).split('\n').map(x => x.trim()).filter(Boolean)) {
      if (/^INFORMACION DEL INVITADO/i.test(l) || /^Crucero -/.test(l)) continue;
      const v = l.match(/\(?\$[\d,]+(?:\.\d+)?\)?/g); if (!v) continue;
      precio.push({ l: l.replace(/\(?\$[\d,]+(?:\.\d+)?\)?/g, '').replace(/Los precios se cotizan.*$/i, '').trim(), v: N(v[v.length - 1]) });
    }
    const gran = (precio.find(x => /Gran total/i.test(x.l)) || {}).v || null;
    // calendario de pagos (lo que realmente se cobra): solo líneas con monto, máx. 8, se detiene antes de cualquier dato de pasajeros
    const pagos = [];
    if (j > 0) for (const l of tx.slice(j + 19, j + 1200).split('\n').map(x => x.trim()).filter(Boolean)) {
      if (/invitad|pasajer|nombre|apellido|correo|tel[eé]fono|documento|pasaporte/i.test(l) || pagos.length >= 8) break;
      const v = l.match(/\(?\$[\d,]+(?:\.\d+)?\)?/g); if (!v) continue;
      pagos.push({ l: l.replace(/\(?\$[\d,]+(?:\.\d+)?\)?/g, '').trim().slice(0, 80), v: N(v[v.length - 1]) });
    }
    // verificación por naviera: títulos y casillas que hablan de servicios adicionales (solo por palabra clave; nunca nombres ni datos de pasajeros)
    const CLAVE = /complement|adicional|paquete|package|bebida|beverage|drink|internet|wi-?fi|spa|foto|photo|cr[eé]dito|credit|propina|gratuit|excursi|seguro|insurance|protecci|upgrade|dining|cena|restaurant/i;
    const pistas = [...new Set([...document.querySelectorAll('h1,h2,h3,h4,h5,h6,legend,label,.panel-title,.card-header,.title,th,strong')]
      .map(e => (e.textContent || '').replace(/\s+/g, ' ').trim()).filter(x => x.length > 3 && x.length < 90 && CLAVE.test(x) && !/invitad|pasajer|hu[eé]sped/i.test(x)))].slice(0, 40);
    // líneas con «total» y monto (para navieras que no usan «Gran total», p. ej. fluviales); sin datos de pasajeros
    const totales = tx.split('\n').map(x => x.trim()).filter(x => /total/i.test(x) && /\$\s?[\d,]+/.test(x) && x.length < 120 && !/invitad|pasajer|tarjeta/i.test(x)).slice(0, 12);
    // Royal/Celebrity: «¿Prepago de propinas/cargos por servicios?» (texto y montos que siguen a esa pregunta)
    const ip = tx.search(/Prepago de propinas/i);
    // montos del prepago de propinas (Royal/Celebrity): SOLO cifras en dólares con su unidad, nunca texto libre.
    // Se mira la pregunta y hasta 2 contenedores arriba; si el contenedor tiene selector de pasajeros, se descarta.
    let propMontos = null;
    const qp = [...document.querySelectorAll('label,span,legend,strong,td,p,div')].find(e => e.children.length < 3 && /Prepago de propinas/i.test(e.textContent || ''));
    if (qp) {
      let e = qp, best = null;
      for (let k = 0; k < 3 && e; k++, e = e.parentElement) {
        const txt = e.textContent || '';
        if (/Select passenger|Add new profile|Seleccionar pasajero/i.test(txt) || e.querySelector('select')) break;
        if (/\$\s?\d/.test(txt)) { best = txt; break; }
      }
      if (best) propMontos = [...new Set((best.match(/\$\s?[\d,]+(?:\.\d+)?(?:\s*(?:USD)?\s*(?:por|per|\/)\s*(?:persona|person|pasajero|guest|noche|night|d[ií]a|day))?/gi) || []).map(x => x.replace(/\s+/g, ' ').trim()))].slice(0, 6);
    }
    const prepago = ip >= 0 ? tx.slice(ip, ip + 500).split(String.fromCharCode(10)).map(x => x.trim()).filter(Boolean).slice(0, 8) : null;
    const secciones = [];
    for (const t of document.querySelectorAll('table')) {
      const cab = T(t.querySelector('tr'));
      if (!/Precio \/ Persona/i.test(cab)) continue;
      let nom = '', e = t;
      for (let k = 0; k < 7 && e && !nom; k++) {
        let s = e.previousElementSibling;
        while (s && !nom) { const x = T(s); if (x && x.length < 60 && !/Descripci/i.test(x)) nom = x; s = s.previousElementSibling; }
        e = e.parentElement;
      }
      const items = [...t.querySelectorAll('tr')].slice(1).map(tr => {
        const td = [...tr.children]; if (td.length < 3) return null;
        const ch = tr.querySelector('input[type=checkbox]');
        const d = T(td[0]).split(' × ')[0].trim();
        return { d, pp: N(T(td[1])), tot: N(T(td[2])), incl: /Incluido/i.test(T(td[1]) + T(td[2])),
          marcado: !!(ch && ch.checked), fijo: !!(ch && ch.disabled), noche: /por noche/i.test(T(td[1])) };
      }).filter(x => x && x.d);
      if (items.length) secciones.push({ nom, items });
    }
    // diagnóstico (Norwegian): hay «Complementos opcionales» pero ninguna tabla «Precio / Persona» → texto del bloque y sus tablas
    let bloqueOpc = null;
    if (!secciones.length) {
      const h = [...document.querySelectorAll('*')].find(e => [...e.childNodes].some(n => n.nodeType === 3 && /Complementos opcionales/i.test(n.textContent)));
      if (h) {
        let e = h; for (let k = 0; k < 8 && e.parentElement && T(e).length < 300; k++) e = e.parentElement;
        const malo = /invitad|pasajer|nombre|apellido|correo|tel[eé]fono|tarjeta|pasaporte|documento/i;
        bloqueOpc = { texto: T(e).slice(0, 3000).split(/(?=Tarjetas de cr[eé]dito|Informaci[oó]n del invitado)/i)[0],
          tablas: [...e.querySelectorAll('table')].slice(0, 6).map(t => [...t.querySelectorAll('tr')].slice(0, 6).map(tr => T(tr).slice(0, 160)).filter(x => !malo.test(x))),
          campos: [...e.querySelectorAll('input,select')].slice(0, 20).map(i => i.type + ':' + (i.name || i.id || '').slice(-40)) };
      }
    }
    const cargando = [...document.querySelectorAll('*')].some(e => e.children.length === 0 && /^LOADING/i.test(T(e)) && e.offsetParent);
    if (bloqueOpc && /Select passenger|Add new profile|Seleccionar pasajero/i.test(JSON.stringify(bloqueOpc))) bloqueOpc = null;
    return { gran, precio, pagos, pistas, totales, propMontos, prepago: prepago && prepago.filter(x => !/passenger|profile|pasajer|,/i.test(x)), bloqueOpc, secciones, cargando, url: location.pathname };
  }

  // Norwegian (y otras): casillas de «Complementos opcionales» sin precio en tabla → se listan para probarlas una por una
  // (marcar → leer el nuevo Gran total → desmarcar). Solo el nombre de la opción; nunca datos de pasajeros.
  function opciones() {
    return [...document.querySelectorAll('.cruise-upgrade-option-input')].map((el, i) => {
      const fila = el.closest('tr') || el.parentElement;
      return { i, nom: T(fila).replace(/\s+/g, ' ').slice(0, 120), cod: (el.value || el.getAttribute('data-code') || '').slice(0, 30), marcado: !!el.checked, bloq: !!el.disabled };
    }).filter(o => o.nom && !/invitad|pasajer|passenger/i.test(o.nom));
  }
  function tocarOpcion(i) { const el = document.querySelectorAll('.cruise-upgrade-option-input')[i]; if (!el) return false; el.click(); return true; }
  function ocupado() { return /Please wait while we update|Espere mientras actualizamos/i.test([...document.querySelectorAll('*')].filter(e => e.offsetParent && e.children.length === 0).map(e => e.textContent).join(' ')); }

  // Royal/Celebrity: estructura de la pregunta «¿Prepago de propinas?» (solo controles Sí/No; jamás listas de pasajeros)
  function prepForm() {
    const q = [...document.querySelectorAll('label,span,legend,strong,td,p,div')].find(e => e.children.length < 3 && /Prepago de propinas/i.test(e.textContent || ''));
    if (!q) return null;
    let e = q; for (let k = 0; k < 3 && e.parentElement && !e.querySelector('input[type=radio],input[type=checkbox],select'); k++) e = e.parentElement;
    const out = [];
    for (const c of e.querySelectorAll('input[type=radio],input[type=checkbox],select')) {
      if (c.tagName === 'SELECT') { const ops = [...c.options].map(o => o.text.trim()); if (ops.every(t => /^(s[ií]|no|yes|-+.*-+|seleccion.*)$/i.test(t))) out.push({ t: 'select', id: (c.id || c.name || '').slice(-40), ops, sel: c.selectedIndex }); }
      else { const l = T(c.closest('label') || c.parentElement); if (/^(s[ií]|no|yes)(\s|$)/i.test(l) && l.length < 20) out.push({ t: c.type, id: (c.id || c.name || '').slice(-40), l, on: c.checked }); }
    }
    return { visible: !!q.offsetParent, controles: out.slice(0, 6) };
  }

  raiz.taComp = { elegir, cabina, leer, opciones, tocarOpcion, ocupado, prepForm };
})(typeof window !== 'undefined' ? window : globalThis);
