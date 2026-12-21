// ⛔ Candado «cruceros-sin-cruce» (21-dic-2026). Frena si vuelve el cruce que cancelaba a diario las corridas programadas.
// Uso: node scripts/revisar-flujos.mjs            → revisa los YAML (sin red)
//      node scripts/revisar-flujos.mjs --corridas → además mira las corridas de 48 h con `gh` (cuenta canceladas)
// Sale con código 1 y explica el motivo si algo no cumple.
import fs from 'node:fs';
import { execSync } from 'node:child_process';

const errores = [];
const leer = (p) => { try { return fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n'); } catch { return null; } };
const sinComentarios = (s) => s.split('\n').map(l => l.replace(/(^|\s)#.*$/, '')).join('\n');

const trab = leer('.github/workflows/trabajador.yml');
const vigia = leer('.github/workflows/vigia-turno.yml');
if (!trab) errores.push('falta .github/workflows/trabajador.yml');
if (!vigia) errores.push('falta .github/workflows/vigia-turno.yml (respaldo horario sin cruce)');

if (trab) {
  const t = sinComentarios(trab);
  // 1) el trabajador NO puede tener «schedule»: con concurrency queda en espera y el turno encadenado lo cancela
  if (/^\s{2}schedule\s*:/m.test(t)) errores.push('trabajador.yml volvió a tener «schedule»: el turno encadenado la cancelará cada día. El horario va en vigia-turno.yml');
  // 2) un solo dueño de la sesión y sin cortar turnos en curso
  if (!/^concurrency:\s*\n\s+group:\s*ta-sesion/m.test(t)) errores.push('trabajador.yml debe tener concurrency.group: ta-sesion (una sola sesión TA a la vez)');
  if (!/cancel-in-progress:\s*false/.test(t)) errores.push('trabajador.yml debe tener cancel-in-progress: false (no cortar un turno en curso)');
  // 3) topes de tiempo: job y paso largo
  if (!/timeout-minutes:\s*359/.test(t)) errores.push('trabajador.yml perdió el tope del job (359 min)');
  const vivo = t.split(/\n\s+- name:/).find(b => b.startsWith(' Cabinas en vivo'));
  if (!vivo || !/timeout-minutes:\s*\d+/.test(vivo)) errores.push('el paso «Cabinas en vivo» necesita timeout-minutes propio (deja tiempo a guardar la sesión)');
  // 4) el encadenado sigue existiendo (sin él, el turno depende solo de la vigía cada 6 h)
  if (!/gh workflow run trabajador\.yml/.test(t)) errores.push('trabajador.yml ya no encadena el próximo turno');
}
if (vigia) {
  const v = sinComentarios(vigia);
  if (!/^\s{2}schedule\s*:/m.test(v)) errores.push('vigia-turno.yml debe tener «schedule» (es el respaldo horario)');
  if (/group:\s*ta-sesion/.test(v)) errores.push('vigia-turno.yml NO puede usar el grupo ta-sesion (volvería el cruce)');
  if (!/--workflow\s+trabajador\.yml/.test(v) || !/in_progress/.test(v) || !/queued/.test(v)) errores.push('vigia-turno.yml debe revisar si hay un turno corriendo o en espera antes de pedir otro');
}

if (process.argv.includes('--corridas')) {
  try {
    const repo = process.env.GITHUB_REPOSITORY ? `-R ${process.env.GITHUB_REPOSITORY}` : '';
    const out = execSync(`gh run list ${repo} --workflow trabajador.yml -L 40 --json databaseId,event,conclusion,createdAt`, { encoding: 'utf8' });
    const desde = Date.now() - 48 * 36e5;
    const canc = JSON.parse(out).filter(r => r.conclusion === 'cancelled' && Date.parse(r.createdAt) > desde && r.event !== 'push');
    // corte: desde que existe la vigía, el trabajador no debería tener canceladas (salvo un push en espera, que es inofensivo)
    const corte = Date.parse(process.env.CRUCE_DESDE || '2026-12-22T00:00:00Z');
    const nuevas = canc.filter(r => Date.parse(r.createdAt) > corte);
    if (nuevas.length) errores.push(`corridas del trabajador canceladas en 48 h: ${nuevas.map(r => `${r.databaseId} (${r.event})`).join(', ')}`);
  } catch (e) { console.log('aviso: no se pudieron leer las corridas (' + String(e.message).split('\n')[0] + ')'); }
}

if (errores.length) { console.error('⛔ CANDADO cruceros-sin-cruce:\n - ' + errores.join('\n - ')); process.exit(1); }
console.log('✅ flujos sin cruce: trabajador sin schedule, un solo dueño de la sesión, vigía con respaldo horario y topes de tiempo');
