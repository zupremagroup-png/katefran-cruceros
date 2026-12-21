# Cruceros KateFran

Catálogo diario y cabinas en vivo para la web de cruceros de KateFran Viajes.

- `catalogo.js`: una vez al día lee todos los cruceros (salidas, precios desde e impuestos). El catálogo se publica en la release **catalogo**.
- `trabajador.js`: atiende los pedidos de «precio exacto» de la web (`cola/`) y deja la respuesta en `vivo/`. Solo consulta precios: nunca reserva ni escribe datos de pasajeros.
- `lib/ta_cabinas.js`: lee las categorías de cabina, las tarifas, los impuestos, las propinas y las bebidas de una salida.

Aquí no hay datos de clientes, costos ni comisiones. La sesión va cifrada (`datos/sesion.enc`) con una llave que solo existe como secreto de GitHub.

## Turnos sin cruce (21-dic-2026)

- `trabajador.yml` ya **no** tiene `schedule`: con `concurrency: ta-sesion` la programada quedaba en espera y el turno encadenado la cancelaba todos los días.
- El respaldo cada 6 h es `vigia-turno.yml` (grupo propio): pide un turno solo si no hay ninguno corriendo o en espera; si el último duró < 30 min (sesión cerrada) no insiste más de una vez al día.
- Candado: `node scripts/revisar-flujos.mjs` (la vigía lo corre en cada vuelta con `--corridas` y frena si reaparece el `schedule` o hay corridas canceladas).
- Los ~5 h 46 min del turno son a propósito: el paso «Cabinas en vivo» atiende precios en vivo hasta el siguiente turno. El catálogo diario tarda ~4 min. Topes: job 359 min, «Cabinas en vivo» 348 min, catálogo 60 min, instalaciones 10/15 min, caché del navegador.
