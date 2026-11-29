# Cruceros KateFran

Catálogo diario y cabinas en vivo para la web de cruceros de KateFran Viajes.

- `catalogo.js`: una vez al día lee todos los cruceros (salidas, precios desde e impuestos). El catálogo se publica en la release **catalogo**.
- `trabajador.js`: atiende los pedidos de «precio exacto» de la web (`cola/`) y deja la respuesta en `vivo/`. Solo consulta precios: nunca reserva ni escribe datos de pasajeros.
- `lib/ta_cabinas.js`: lee las categorías de cabina, las tarifas, los impuestos, las propinas y las bebidas de una salida.

Aquí no hay datos de clientes, costos ni comisiones. La sesión va cifrada (`datos/sesion.enc`) con una llave que solo existe como secreto de GitHub.
