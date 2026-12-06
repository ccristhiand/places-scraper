// Finanzas: gastos del negocio, socios que los pagan y devoluciones a esos socios.
//  · Un gasto lo paga un SOCIO (el negocio le queda debiendo) o la CAJA (ingresos ya cobrados).
//  · Pendiente por socio = gastos que pagó − devoluciones recibidas.
//  · Caja = cobros de suscripciones + "monto para el negocio" de cada proyecto − gastos por caja − devoluciones.
//    De los proyectos no se cuentan sus pagos: solo la parte que es del negocio, completa desde su fecha.
// Todo se totaliza en soles: los gastos en dólares guardan su tipo de cambio del día; los
// cobros en dólares se convierten con el tipo de cambio de referencia (editable).
const express = require('express');
const router  = express.Router();
const db      = require('../db');
const { audit } = require('../lib/audit');
const { requirePerm } = require('../lib/auth');
const { uploadDoc } = require('../lib/uploads');
const { ah, HttpError, texto, entero } = require('../lib/utils');
const { r2, fechaLima, sumarMeses } = require('../lib/suscripciones');

const ver = requirePerm('finanzas.ver');
const gestionar = requirePerm('finanzas.gestionar');
const MONEDAS = ['PEN', 'USD'];
const METODOS = ['tarjeta', 'transferencia', 'yape', 'plin', 'efectivo', 'otro'];
const CLAVE_TC = 'finanzas_tipo_cambio';
const fechaOk = x => (x && /^\d{4}-\d{2}-\d{2}$/.test(x) ? x : null);
const num = x => { const n = parseFloat(x); return Number.isFinite(n) ? n : NaN; };
// Lo que aporta un proyecto a la caja: monto fijo o % de su precio total
const EMPRESA = "CASE WHEN monto_empresa_tipo = 'porcentaje' THEN monto * monto_empresa / 100 ELSE monto_empresa END";
const archivo = req => (req.file ? `/uploads/docs/${req.file.filename}` : null);

async function tipoCambio() {
  const [[r]] = await db.query('SELECT valor FROM configuracion WHERE clave = ?', [CLAVE_TC]);
  const n = num(r?.valor);
  return n > 0 ? n : 3.75;
}

// ── Saldos ──────────────────────────────────────────────────────────────────
async function socios() {
  const [rows] = await db.query(`SELECT s.id, s.nombre, s.usuario_id, s.activo, u.nombre AS usuario_nombre,
      (SELECT COALESCE(SUM(g.monto_pen), 0) FROM gastos g WHERE g.socio_id = s.id AND g.pagado_por = 'socio') AS aportado,
      (SELECT COALESCE(SUM(d.monto), 0) FROM socio_devoluciones d WHERE d.socio_id = s.id) AS devuelto
    FROM socios s LEFT JOIN usuarios u ON u.id = s.usuario_id ORDER BY s.activo DESC, s.nombre`);
  rows.forEach(s => { s.aportado = r2(s.aportado); s.devuelto = r2(s.devuelto); s.pendiente = r2(s.aportado - s.devuelto); });
  return rows;
}

// Ingresos por moneda: pagos de suscripciones + monto para el negocio de los proyectos
async function cobros() {
  const [sus] = await db.query(`SELECT s.moneda, COALESCE(SUM(x.monto), 0) AS total FROM suscripcion_pagos x
    JOIN suscripciones s ON s.id = x.suscripcion_id GROUP BY s.moneda`);
  const [pro] = await db.query(`SELECT moneda, COALESCE(SUM(${EMPRESA}), 0) AS total FROM proyectos
    WHERE monto_empresa > 0 AND monto_empresa_fecha <= CURDATE() AND estado <> 'cancelado' GROUP BY moneda`);
  const out = { suscripciones: {}, proyectos: {} };
  sus.forEach(r => { out.suscripciones[r.moneda || 'PEN'] = r2(r.total); });
  pro.forEach(r => { out.proyectos[r.moneda || 'PEN'] = r2(r.total); });
  return out;
}
const enSoles = (porMoneda, tc) => r2(Object.entries(porMoneda).reduce((t, [m, v]) => t + (m === 'USD' ? v * tc : v), 0));

async function caja() {
  const tc = await tipoCambio();
  const c = await cobros();
  const ingresos = r2(enSoles(c.suscripciones, tc) + enSoles(c.proyectos, tc));
  const [[g]] = await db.query("SELECT COALESCE(SUM(monto_pen), 0) AS t FROM gastos WHERE pagado_por = 'caja'");
  const [[d]] = await db.query('SELECT COALESCE(SUM(monto), 0) AS t FROM socio_devoluciones');
  const gastos = r2(g.t), devoluciones = r2(d.t);
  return { ingresos, gastos, devoluciones, saldo: r2(ingresos - gastos - devoluciones), cobros: c, tipo_cambio: tc };
}

// Ingreso mensual esperado de suscripciones activas y en prueba (en soles)
async function recurrente(tc) {
  const S = require('../lib/suscripciones');
  const [subs] = await db.query(`SELECT s.id, s.estado, s.ciclo, s.moneda, s.precio_especial, s.descuento_pct,
      p.nombre, p.precio_mensual, p.precio_trimestral, p.precio_anual
    FROM suscripciones s JOIN saas_planes p ON p.id = s.plan_id WHERE s.estado IN ('activa','prueba')`);
  if (!subs.length) return { activas: 0, en_prueba: 0, mrr: 0, mrr_prueba: 0 };
  const [ints] = await db.query(`SELECT si.suscripcion_id, si.precio_mensual, i.nombre FROM suscripcion_integraciones si
    JOIN saas_integraciones i ON i.id = si.integracion_id WHERE si.activo = 1 AND si.suscripcion_id IN (?)`, [subs.map(s => s.id)]);
  const out = { activas: 0, en_prueba: 0, mrr: 0, mrr_prueba: 0 };
  for (const s of subs) {
    const { mensual } = S.calcular(s, s, ints.filter(i => i.suscripcion_id === s.id));
    const pen = s.moneda === 'USD' ? mensual * tc : mensual;
    if (s.estado === 'activa') { out.activas++; out.mrr += pen; } else { out.en_prueba++; out.mrr_prueba += pen; }
  }
  out.mrr = r2(out.mrr); out.mrr_prueba = r2(out.mrr_prueba);
  return out;
}

// ════════════════════════════════════════════════════════════════════════
//  Resumen
// ════════════════════════════════════════════════════════════════════════
router.get('/resumen', ver, ah(async (req, res) => {
  const k = await caja();
  const hoy = fechaLima();
  const desde12 = `${sumarMeses(hoy.slice(0, 8) + '01', -11)}`;
  // Serie de los últimos 12 meses: cobros y gastos (todos, sin importar quién los pagó)
  const [gm] = await db.query(`SELECT DATE_FORMAT(fecha, '%Y-%m') AS mes, SUM(monto_pen) AS total FROM gastos
    WHERE fecha >= ? GROUP BY mes`, [desde12]);
  const [im] = await db.query(`SELECT mes, moneda, SUM(total) AS total FROM (
      SELECT DATE_FORMAT(x.fecha, '%Y-%m') AS mes, s.moneda, x.monto AS total FROM suscripcion_pagos x JOIN suscripciones s ON s.id = x.suscripcion_id WHERE x.fecha >= ?
      UNION ALL
      SELECT DATE_FORMAT(monto_empresa_fecha, '%Y-%m') AS mes, moneda, ${EMPRESA} AS total FROM proyectos
        WHERE monto_empresa > 0 AND monto_empresa_fecha >= ? AND monto_empresa_fecha <= CURDATE() AND estado <> 'cancelado'
    ) t GROUP BY mes, moneda`, [desde12, desde12]);
  const meses = [];
  for (let i = 0; i < 12; i++) {
    const mes = sumarMeses(desde12, i).slice(0, 7);
    const gastos = r2(gm.find(r => r.mes === mes)?.total);
    const ingresos = r2(im.filter(r => r.mes === mes).reduce((t, r) => t + (r.moneda === 'USD' ? r.total * k.tipo_cambio : Number(r.total)), 0));
    meses.push({ mes, ingresos, gastos, neto: r2(ingresos - gastos) });
  }
  const anio = hoy.slice(0, 4);
  const [porCategoria] = await db.query(`SELECT c.id, c.nombre, c.color, SUM(g.monto_pen) AS total FROM gastos g
    JOIN gasto_categorias c ON c.id = g.categoria_id WHERE g.fecha >= ? GROUP BY c.id ORDER BY total DESC`, [`${anio}-01-01`]);
  porCategoria.forEach(c => { c.total = r2(c.total); });
  const [[tot]] = await db.query("SELECT COALESCE(SUM(monto_pen), 0) AS total, COALESCE(SUM(CASE WHEN fecha >= ? THEN monto_pen END), 0) AS mes FROM gastos", [`${hoy.slice(0, 7)}-01`]);
  res.json({
    ok: true,
    socios: await socios(),
    caja: k,
    recurrente: await recurrente(k.tipo_cambio),
    gastos_total: r2(tot.total), gastos_mes: r2(tot.mes),
    meses, por_categoria: porCategoria, anio,
  });
}));

router.put('/tipo-cambio', gestionar, ah(async (req, res) => {
  const tc = num(req.body.tipo_cambio);
  if (!(tc > 0 && tc < 100)) throw new HttpError(422, 'Escribe un tipo de cambio válido.');
  await db.query(`INSERT INTO configuracion (clave, valor, descripcion) VALUES (?, ?, 'Tipo de cambio USD→PEN de referencia (finanzas)')
    ON DUPLICATE KEY UPDATE valor = VALUES(valor)`, [CLAVE_TC, String(tc)]);
  res.json({ ok: true });
}));

// ════════════════════════════════════════════════════════════════════════
//  Categorías
// ════════════════════════════════════════════════════════════════════════
router.get('/categorias', ver, ah(async (req, res) => {
  const [rows] = await db.query(`SELECT c.*, (SELECT COUNT(*) FROM gastos g WHERE g.categoria_id = c.id) AS en_uso
    FROM gasto_categorias c ORDER BY c.activo DESC, c.orden, c.nombre`);
  res.json({ ok: true, rows });
}));

function leerCategoria(b) {
  const nombre = texto(b.nombre, 80);
  if (!nombre) throw new HttpError(422, 'Ponle un nombre a la categoría.');
  const color = /^#[0-9a-f]{6}$/i.test(b.color || '') ? b.color : '#64748b';
  return { nombre, color, orden: entero(b.orden, 0, 0, 999) };
}
router.post('/categorias', gestionar, ah(async (req, res) => {
  const [r] = await db.query('INSERT INTO gasto_categorias SET ?', [leerCategoria(req.body)]);
  res.status(201).json({ ok: true, id: r.insertId });
}));
router.put('/categorias/:id', gestionar, ah(async (req, res) => {
  const activo = req.body.activo === false || req.body.activo === 0 || req.body.activo === '0' ? 0 : 1;
  await db.query('UPDATE gasto_categorias SET ? WHERE id = ?', [{ ...leerCategoria(req.body), activo }, req.params.id]);
  res.json({ ok: true });
}));
router.delete('/categorias/:id', gestionar, ah(async (req, res) => {
  const [[{ n }]] = await db.query('SELECT COUNT(*) AS n FROM gastos WHERE categoria_id = ?', [req.params.id]);
  if (n) {
    await db.query('UPDATE gasto_categorias SET activo = 0 WHERE id = ?', [req.params.id]);
    return res.json({ ok: true, desactivado: true });
  }
  await db.query('DELETE FROM gasto_categorias WHERE id = ?', [req.params.id]);
  res.json({ ok: true });
}));

// ════════════════════════════════════════════════════════════════════════
//  Socios
// ════════════════════════════════════════════════════════════════════════
router.get('/socios', ver, ah(async (req, res) => res.json({ ok: true, rows: await socios() })));

router.post('/socios', gestionar, ah(async (req, res) => {
  const nombre = texto(req.body.nombre, 120);
  if (!nombre) throw new HttpError(422, 'Escribe el nombre del socio.');
  const [r] = await db.query('INSERT INTO socios SET ?', [{ nombre, usuario_id: parseInt(req.body.usuario_id, 10) || null }]);
  await audit(req, 'socio_creado', { entidad: 'socio', entidadId: r.insertId, detalle: { nombre } });
  res.status(201).json({ ok: true, id: r.insertId });
}));

router.put('/socios/:id', gestionar, ah(async (req, res) => {
  const nombre = texto(req.body.nombre, 120);
  if (!nombre) throw new HttpError(422, 'Escribe el nombre del socio.');
  const activo = req.body.activo === false || req.body.activo === 0 || req.body.activo === '0' ? 0 : 1;
  await db.query('UPDATE socios SET ? WHERE id = ?', [{ nombre, usuario_id: parseInt(req.body.usuario_id, 10) || null, activo }, req.params.id]);
  res.json({ ok: true });
}));

router.delete('/socios/:id', gestionar, ah(async (req, res) => {
  const [[{ n }]] = await db.query(`SELECT (SELECT COUNT(*) FROM gastos WHERE socio_id = ?) + (SELECT COUNT(*) FROM socio_devoluciones WHERE socio_id = ?) AS n`,
    [req.params.id, req.params.id]);
  if (n) {
    await db.query('UPDATE socios SET activo = 0 WHERE id = ?', [req.params.id]);
    return res.json({ ok: true, desactivado: true });
  }
  await db.query('DELETE FROM socios WHERE id = ?', [req.params.id]);
  res.json({ ok: true });
}));

// ════════════════════════════════════════════════════════════════════════
//  Gastos
// ════════════════════════════════════════════════════════════════════════
const SELECT_GASTO = `SELECT g.id, DATE_FORMAT(g.fecha, '%Y-%m-%d') AS fecha, g.categoria_id, g.descripcion, g.proveedor, g.moneda,
    g.monto, g.tipo_cambio, g.monto_pen, g.pagado_por, g.socio_id, g.metodo, g.comprobante_url, g.notas, g.created_at,
    c.nombre AS categoria, c.color AS categoria_color, s.nombre AS socio, u.nombre AS registrado_por_nombre
  FROM gastos g JOIN gasto_categorias c ON c.id = g.categoria_id LEFT JOIN socios s ON s.id = g.socio_id
  LEFT JOIN usuarios u ON u.id = g.registrado_por`;

router.get('/gastos', ver, ah(async (req, res) => {
  const w = ['1=1'], v = [];
  const q = req.query;
  if (fechaOk(q.desde)) { w.push('g.fecha >= ?'); v.push(q.desde); }
  if (fechaOk(q.hasta)) { w.push('g.fecha <= ?'); v.push(q.hasta); }
  if (q.categoria_id) { w.push('g.categoria_id = ?'); v.push(parseInt(q.categoria_id, 10)); }
  if (q.pagado_por === 'caja') w.push("g.pagado_por = 'caja'");
  else if (q.socio_id) { w.push("g.pagado_por = 'socio' AND g.socio_id = ?"); v.push(parseInt(q.socio_id, 10)); }
  if (q.q) { const t = `%${q.q}%`; w.push('(g.descripcion LIKE ? OR g.proveedor LIKE ? OR g.notas LIKE ?)'); v.push(t, t, t); }
  const [rows] = await db.query(`${SELECT_GASTO} WHERE ${w.join(' AND ')} ORDER BY g.fecha DESC, g.id DESC LIMIT 2000`, v);
  rows.forEach(g => { g.monto = r2(g.monto); g.monto_pen = r2(g.monto_pen); g.tipo_cambio = Number(g.tipo_cambio); });
  res.json({ ok: true, rows, total: r2(rows.reduce((t, g) => t + g.monto_pen, 0)) });
}));

async function leerGasto(req) {
  const b = req.body;
  const fecha = fechaOk(b.fecha);
  if (!fecha) throw new HttpError(422, 'Indica la fecha del gasto.');
  const [[cat]] = await db.query('SELECT id FROM gasto_categorias WHERE id = ?', [parseInt(b.categoria_id, 10)]);
  if (!cat) throw new HttpError(422, 'Elige la categoría.');
  const descripcion = texto(b.descripcion, 200);
  if (!descripcion) throw new HttpError(422, 'Describe el gasto.');
  const monto = r2(num(b.monto));
  if (!(monto > 0)) throw new HttpError(422, 'Escribe el monto.');
  const moneda = MONEDAS.includes(b.moneda) ? b.moneda : 'PEN';
  let tc = 1;
  if (moneda !== 'PEN') {
    tc = num(b.tipo_cambio);
    if (!(tc > 0 && tc < 100)) throw new HttpError(422, 'Indica el tipo de cambio del día.');
  }
  const pagadoPor = b.pagado_por === 'caja' ? 'caja' : 'socio';
  let socioId = null;
  if (pagadoPor === 'socio') {
    const [[s]] = await db.query('SELECT id FROM socios WHERE id = ?', [parseInt(b.socio_id, 10)]);
    if (!s) throw new HttpError(422, 'Elige qué socio pagó el gasto.');
    socioId = s.id;
  }
  return {
    fecha, categoria_id: cat.id, descripcion, proveedor: texto(b.proveedor, 120), moneda, monto,
    tipo_cambio: tc, monto_pen: r2(monto * tc), pagado_por: pagadoPor, socio_id: socioId,
    metodo: METODOS.includes(b.metodo) ? b.metodo : 'otro', notas: texto(b.notas, 500),
  };
}

router.post('/gastos', gestionar, uploadDoc.single('comprobante'), ah(async (req, res) => {
  const d = await leerGasto(req);
  Object.assign(d, { comprobante_url: archivo(req), registrado_por: req.user.id });
  const [r] = await db.query('INSERT INTO gastos SET ?', [d]);
  await audit(req, 'gasto_creado', { entidad: 'gasto', entidadId: r.insertId, detalle: { monto: d.monto, moneda: d.moneda, pagado_por: d.pagado_por, socio: d.socio_id } });
  res.status(201).json({ ok: true, id: r.insertId });
}));

router.put('/gastos/:id', gestionar, uploadDoc.single('comprobante'), ah(async (req, res) => {
  const [[previo]] = await db.query('SELECT id, monto, socio_id FROM gastos WHERE id = ?', [req.params.id]);
  if (!previo) throw new HttpError(404, 'Gasto no encontrado');
  const d = await leerGasto(req);
  if (req.file) d.comprobante_url = archivo(req);
  else if (req.body.quitar_comprobante === '1') d.comprobante_url = null;
  await db.query('UPDATE gastos SET ? WHERE id = ?', [d, previo.id]);
  await audit(req, 'gasto_editado', { entidad: 'gasto', entidadId: previo.id, detalle: { antes: { monto: previo.monto, socio: previo.socio_id }, monto: d.monto, socio: d.socio_id } });
  res.json({ ok: true });
}));

router.delete('/gastos/:id', gestionar, ah(async (req, res) => {
  const [[g]] = await db.query('SELECT id, descripcion, monto, moneda, socio_id FROM gastos WHERE id = ?', [req.params.id]);
  if (!g) throw new HttpError(404, 'Gasto no encontrado');
  await db.query('DELETE FROM gastos WHERE id = ?', [g.id]);
  await audit(req, 'gasto_eliminado', { entidad: 'gasto', entidadId: g.id, detalle: g });
  res.json({ ok: true });
}));

// ════════════════════════════════════════════════════════════════════════
//  Devoluciones a socios (salen de la caja)
// ════════════════════════════════════════════════════════════════════════
router.get('/devoluciones', ver, ah(async (req, res) => {
  const w = ['1=1'], v = [];
  if (req.query.socio_id) { w.push('d.socio_id = ?'); v.push(parseInt(req.query.socio_id, 10)); }
  const [rows] = await db.query(`SELECT d.id, d.socio_id, DATE_FORMAT(d.fecha, '%Y-%m-%d') AS fecha, d.monto, d.metodo, d.referencia,
      d.comprobante_url, d.notas, s.nombre AS socio, u.nombre AS registrado_por_nombre
    FROM socio_devoluciones d JOIN socios s ON s.id = d.socio_id LEFT JOIN usuarios u ON u.id = d.registrado_por
    WHERE ${w.join(' AND ')} ORDER BY d.fecha DESC, d.id DESC LIMIT 1000`, v);
  rows.forEach(d => { d.monto = r2(d.monto); });
  res.json({ ok: true, rows });
}));

router.post('/devoluciones', gestionar, uploadDoc.single('comprobante'), ah(async (req, res) => {
  const b = req.body;
  const socioId = parseInt(b.socio_id, 10);
  const socio = (await socios()).find(s => s.id === socioId);
  if (!socio) throw new HttpError(422, 'Elige a qué socio se le devuelve.');
  const monto = r2(num(b.monto));
  if (!(monto > 0)) throw new HttpError(422, 'Escribe el monto devuelto.');
  if (monto > socio.pendiente + 0.009)
    throw new HttpError(422, `A ${socio.nombre} solo se le debe S/ ${socio.pendiente.toFixed(2)}.`);
  const k = await caja();
  if (monto > k.saldo + 0.009 && b.forzar !== '1')
    throw new HttpError(409, `La caja tiene S/ ${k.saldo.toFixed(2)}: no alcanza para devolver S/ ${monto.toFixed(2)}.`, 'SIN_CAJA');
  const d = {
    socio_id: socio.id, fecha: fechaOk(b.fecha) || fechaLima(), monto,
    metodo: METODOS.includes(b.metodo) ? b.metodo : 'transferencia', referencia: texto(b.referencia, 150),
    notas: texto(b.notas, 300), comprobante_url: archivo(req), registrado_por: req.user.id,
  };
  const [r] = await db.query('INSERT INTO socio_devoluciones SET ?', [d]);
  await audit(req, 'devolucion_socio', { entidad: 'socio', entidadId: socio.id, detalle: { monto, fecha: d.fecha, forzada: b.forzar === '1' } });
  res.status(201).json({ ok: true, id: r.insertId });
}));

router.delete('/devoluciones/:id', gestionar, ah(async (req, res) => {
  const [[d]] = await db.query('SELECT id, socio_id, monto, fecha FROM socio_devoluciones WHERE id = ?', [req.params.id]);
  if (!d) throw new HttpError(404, 'Devolución no encontrada');
  await db.query('DELETE FROM socio_devoluciones WHERE id = ?', [d.id]);
  await audit(req, 'devolucion_eliminada', { entidad: 'socio', entidadId: d.socio_id, detalle: d });
  res.json({ ok: true });
}));

module.exports = router;
