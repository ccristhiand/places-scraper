// Finanzas: gastos del negocio, quién los pagó (un socio o la caja) y devoluciones a los socios.
// Todo se muestra en soles; los gastos en dólares guardan su tipo de cambio del día.
import { html, raw, icon, api, render as dibujar, acciones, can, vacio, toast, toastError, $, $$, cargando, opciones, usuarios, debounce,
  modal, formModal, confirmar, conCarga } from '../core.js';

const METODOS = { tarjeta: 'Tarjeta', transferencia: 'Transferencia', yape: 'Yape', plin: 'Plin', efectivo: 'Efectivo', otro: 'Otro' };
const soles = v => Number(v || 0).toLocaleString('es-PE', { style: 'currency', currency: 'PEN', minimumFractionDigits: 2, maximumFractionDigits: 2 });
const dinero = (v, m = 'PEN') => Number(v || 0).toLocaleString('es-PE', { style: 'currency', currency: m, minimumFractionDigits: 2, maximumFractionDigits: 2 });
const hoyISO = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Lima' }).format(new Date());
const fechaCorta = s => (s ? new Date(`${s}T12:00:00`).toLocaleDateString('es-PE', { day: '2-digit', month: 'short', year: 'numeric' }) : '—');
const nombreMes = m => new Date(`${m}-01T12:00:00`).toLocaleDateString('es-PE', { month: 'short', year: '2-digit' });
const r2 = n => Math.round(Number(n || 0) * 100) / 100;

let st;

export async function render(el, params) {
  st = { tab: ['gastos', 'devoluciones', 'ajustes'].includes(params[0]) ? params[0] : 'resumen', f: {}, res: null, cats: [], socios: [] };
  const gestion = can('finanzas.gestionar');
  dibujar(el, html`
    <div class="page-head"><div><h1>Finanzas</h1><p>Gastos del negocio, lo que puso cada socio y lo que ya se le devolvió.</p></div>
      <div class="actions"><div class="seg">
        <button data-act="tab" data-tab="resumen">${icon('chart', 'sm')} Resumen</button>
        <button data-act="tab" data-tab="gastos">${icon('list', 'sm')} Gastos</button>
        <button data-act="tab" data-tab="devoluciones">${icon('refresh', 'sm')} Devoluciones</button>
        <button data-act="tab" data-tab="ajustes">${icon('settings', 'sm')} Socios y categorías</button></div>
      ${gestion ? html`<button class="btn btn-primary" data-act="gasto-nuevo">${icon('plus', 'sm')} Registrar gasto</button>` : ''}</div></div>
    <div data-cont>${cargando()}</div>`);

  const recargar = () => pintarTab(el);
  acciones(el, {
    tab: b => { st.tab = b.dataset.tab; recargar(); },
    'gasto-nuevo': async () => { if (await formGasto()) recargar(); },
    'gasto-editar': async b => { if (await formGasto(st.gastos.find(g => g.id === +b.dataset.id))) recargar(); },
    'gasto-duplicar': async b => { const g = st.gastos.find(x => x.id === +b.dataset.id); if (await formGasto({ ...g, id: null, fecha: hoyISO(), comprobante_url: null })) recargar(); },
    'gasto-borrar': b => borrar(`/api/finanzas/gastos/${b.dataset.id}`, 'Se elimina el gasto y deja de sumar a lo que se debe al socio.', recargar),
    devolver: async b => { if (await formDevolucion(+b.dataset.socio || null, b.dataset.monto)) recargar(); },
    'dev-borrar': b => borrar(`/api/finanzas/devoluciones/${b.dataset.id}`, 'Se elimina la devolución: el monto vuelve a figurar como pendiente.', recargar),
    'ver-socio': b => { st.tab = 'gastos'; st.f = { socio_id: b.dataset.socio }; recargar(); },
    'socio-nuevo': async () => { if (await formSocio()) recargar(); },
    'socio-editar': async b => { if (await formSocio(st.socios.find(s => s.id === +b.dataset.id))) recargar(); },
    'socio-borrar': b => borrar(`/api/finanzas/socios/${b.dataset.id}`, '¿Eliminar este socio?', recargar),
    'cat-nueva': async () => { if (await formCategoria()) recargar(); },
    'cat-editar': async b => { if (await formCategoria(st.cats.find(c => c.id === +b.dataset.id))) recargar(); },
    'cat-borrar': b => borrar(`/api/finanzas/categorias/${b.dataset.id}`, '¿Eliminar esta categoría?', recargar),
    'tc-editar': async () => { if (await formTipoCambio()) recargar(); },
  });
  el.addEventListener('change', e => { if (e.target.dataset.f !== undefined) { st.f[e.target.dataset.f] = e.target.value; cargarGastos(el); } });
  el.addEventListener('input', debounce(e => { if (e.target.matches('[data-q]')) { st.f.q = e.target.value; cargarGastos(el); } }, 300));
  await pintarTab(el);
}

async function borrar(url, pregunta, despues) {
  if (!(await confirmar(pregunta, { titulo: '¿Eliminar?', ok: 'Eliminar', peligro: true }))) return;
  try {
    const r = await api.del(url);
    toast(r.desactivado ? 'Está en uso: se desactivó en lugar de eliminarse' : 'Eliminado', r.desactivado ? 'info' : 'success');
    despues();
  } catch (e) { toastError(e); }
}

async function catalogos() {
  const [c, s] = await Promise.all([api.get('/api/finanzas/categorias'), api.get('/api/finanzas/socios')]);
  st.cats = c.rows; st.socios = s.rows;
}

async function pintarTab(el) {
  $$('[data-act="tab"]', el).forEach(b => b.classList.toggle('active', b.dataset.tab === st.tab));
  const cont = $('[data-cont]', el);
  dibujar(cont, cargando());
  try {
    await catalogos();
    if (st.tab === 'resumen') return await pintarResumen(cont);
    if (st.tab === 'gastos') {
      dibujar(cont, html`<div class="toolbar">
        <div class="search">${icon('search', 'sm')}<input class="input" data-q placeholder="Buscar por descripción o proveedor…" value="${st.f.q || ''}"></div>
        <select class="select" data-f="categoria_id">${opciones(st.cats.map(c => [c.id, c.nombre]), st.f.categoria_id, { vacio: 'Todas las categorías' })}</select>
        <select class="select" data-f="socio_id">${opciones([...st.socios.map(s => [s.id, `Pagó ${s.nombre}`]), ['caja', 'Pagado con caja']], st.f.pagado_por === 'caja' ? 'caja' : st.f.socio_id, { vacio: 'Pagado por cualquiera' })}</select>
        <label class="row small">Desde <input class="input" type="date" data-f="desde" value="${st.f.desde || ''}"></label>
        <label class="row small">Hasta <input class="input" type="date" data-f="hasta" value="${st.f.hasta || ''}"></label>
      </div><div data-lista>${cargando()}</div>`);
      return await cargarGastos(el);
    }
    if (st.tab === 'devoluciones') return await pintarDevoluciones(cont);
    pintarAjustes(cont);
  } catch (e) { toastError(e); }
}

// ── Resumen ─────────────────────────────────────────────────────────────────
async function pintarResumen(cont) {
  const r = st.res = await api.get('/api/finanzas/resumen');
  const gestion = can('finanzas.gestionar');
  const k = r.caja, rec = r.recurrente;
  const pendienteTotal = r2(r.socios.reduce((t, s) => t + Math.max(0, s.pendiente), 0));
  const kpi = (label, valor, sub, tono = '') => html`<div class="card kpi"><div><div class="kpi-label">${label}</div>
    <div class="kpi-value" style="${tono}">${valor}</div>${sub ? html`<div class="kpi-sub">${sub}</div>` : ''}</div></div>`;

  if (!r.socios.length) {
    dibujar(cont, html`<div class="card">${vacio({ icono: 'users', titulo: 'Primero registra a los socios',
      texto: 'Así cada gasto queda a nombre de quien lo pagó y se sabe cuánto devolverle a cada uno.',
      accion: gestion ? html`<button class="btn btn-primary" data-act="socio-nuevo">${icon('userPlus', 'sm')} Agregar socio</button>` : '' })}</div>`);
    return;
  }
  // Reparto sugerido de la caja: en proporción a lo que se debe a cada uno
  const repartible = Math.min(Math.max(0, k.saldo), pendienteTotal);
  const sugerido = s => (pendienteTotal > 0 && s.pendiente > 0 ? r2(Math.floor(repartible * (s.pendiente / pendienteTotal) * 100) / 100) : 0);
  const maxMes = Math.max(1, ...r.meses.map(m => Math.max(m.ingresos, m.gastos)));
  const totalCat = r.por_categoria.reduce((t, c) => t + c.total, 0);

  dibujar(cont, html`
    <div class="grid c4 mb">
      ${kpi('Caja disponible', soles(k.saldo), `Ingresos ${soles(k.ingresos)} − gastos ${soles(k.gastos)} − devuelto ${soles(k.devoluciones)}`, k.saldo < 0 ? 'color:var(--danger)' : '')}
      ${kpi('Por devolver a socios', soles(pendienteTotal), `Invertido en total: ${soles(r.socios.reduce((t, s) => t + s.aportado, 0))}`, pendienteTotal ? 'color:var(--warning)' : '')}
      ${kpi('Ingreso mensual', soles(rec.mrr), `${rec.activas} suscripción(es) que pagan`)}
      ${kpi('En prueba', rec.en_prueba, rec.en_prueba ? `Si pagan: +${soles(rec.mrr_prueba)}/mes` : 'Sin clientes en prueba')}
    </div>

    <div class="card mb"><div class="card-head"><div><h3>${icon('users', 'sm')} Socios</h3>
        <div class="xs muted" style="margin-top:2px">Lo que puso cada uno en gastos y lo que se le devolvió.</div></div>
      ${gestion && repartible > 0 ? html`<span class="small muted">Caja para repartir: <b>${soles(repartible)}</b></span>` : ''}</div>
      <div class="table-wrap"><table class="table"><thead><tr><th>Socio</th><th class="num">Puso</th><th class="num">Devuelto</th><th class="num">Pendiente</th><th style="width:22%">Avance</th><th></th></tr></thead><tbody>
      ${r.socios.filter(s => Number(s.activo) || s.pendiente).map(s => { const pct = s.aportado ? Math.min(100, (s.devuelto / s.aportado) * 100) : 0, sug = sugerido(s);
        return html`<tr>
        <td><a href="#" class="strong" data-act="ver-socio" data-socio="${s.id}">${s.nombre}</a>${s.usuario_nombre ? html`<div class="xs muted">${s.usuario_nombre}</div>` : ''}</td>
        <td class="num small">${soles(s.aportado)}</td><td class="num small">${soles(s.devuelto)}</td>
        <td class="num small strong" style="${s.pendiente > 0 ? 'color:var(--warning)' : ''}">${soles(s.pendiente)}</td>
        <td><div class="progress"><div style="width:${raw(pct.toFixed(1))}%;height:100%;background:var(--success)"></div></div><div class="xs muted">${Math.round(pct)} % devuelto</div></td>
        <td class="nowrap">${gestion && s.pendiente > 0 ? html`<button class="btn btn-xs ${sug ? 'btn-primary' : ''}" data-act="devolver" data-socio="${s.id}" data-monto="${sug || ''}">
          ${icon('dollar', 'sm')} ${sug ? `Devolver ${soles(sug)}` : 'Devolver'}</button>` : ''}</td></tr>`; })}
      </tbody></table></div>
      ${gestion && repartible > 0 && r.socios.filter(s => s.pendiente > 0).length > 1 ? html`<div class="card-body xs muted">El monto sugerido reparte la caja en proporción a lo que se debe a cada socio. Puedes cambiarlo al registrar.</div>` : ''}
    </div>

    <div class="grid c2">
      <div class="card"><div class="card-head"><div><h3>${icon('chart', 'sm')} Últimos 12 meses</h3><div class="xs muted" style="margin-top:2px">Ingresos = pagos de suscripciones + la parte para el negocio de cada proyecto.</div></div>
        <span class="legend"><span><i style="background:var(--success)"></i>Ingresos</span><span><i style="background:var(--danger)"></i>Gastos</span></span></div>
        <div class="table-wrap"><table class="table"><thead><tr><th>Mes</th><th style="width:40%"></th><th class="num">Ingresos</th><th class="num">Gastos</th><th class="num">Neto</th></tr></thead><tbody>
        ${[...r.meses].reverse().map(m => html`<tr><td class="small nowrap" style="text-transform:capitalize">${nombreMes(m.mes)}</td>
          <td><div style="height:5px;border-radius:3px;background:var(--success);width:${raw(((m.ingresos / maxMes) * 100).toFixed(1))}%"></div>
            <div style="height:5px;border-radius:3px;background:var(--danger);margin-top:2px;width:${raw(((m.gastos / maxMes) * 100).toFixed(1))}%"></div></td>
          <td class="num small">${m.ingresos ? soles(m.ingresos) : '—'}</td><td class="num small">${m.gastos ? soles(m.gastos) : '—'}</td>
          <td class="num small strong" style="color:${raw(m.neto < 0 ? 'var(--danger)' : m.neto > 0 ? 'var(--success)' : 'inherit')}">${m.ingresos || m.gastos ? soles(m.neto) : '—'}</td></tr>`)}
        </tbody></table></div></div>

      <div class="card"><div class="card-head"><h3>${icon('tag', 'sm')} Gastos ${r.anio} por categoría</h3><span class="small">Total: <b>${soles(totalCat)}</b></span></div>
        <div class="card-body">${r.por_categoria.length ? r.por_categoria.map(c => html`<div class="hbar"><div class="hbar-label truncate" title="${c.nombre}">${c.nombre}</div>
          <div class="hbar-track"><div class="hbar-fill" style="width:${raw(((c.total / Math.max(1, r.por_categoria[0].total)) * 100).toFixed(1))}%;background:${raw(c.color)}"></div></div>
          <div class="hbar-val">${soles(c.total)}</div></div>`) : html`<p class="muted small">Sin gastos este año.</p>`}
          <div class="divider" style="margin:12px 0"></div>
          <div class="row between small"><span class="muted">Gastado este mes</span><b>${soles(r.gastos_mes)}</b></div>
          <div class="row between small" style="margin-top:4px"><span class="muted">Gastado desde el inicio</span><b>${soles(r.gastos_total)}</b></div>
          <div class="row between small" style="margin-top:4px"><span class="muted">Tipo de cambio de referencia (cobros en US$)</span>
            <span><b>${k.tipo_cambio}</b> ${gestion ? html`<button class="btn btn-ghost btn-xs btn-icon" data-act="tc-editar" aria-label="Cambiar">${icon('edit', 'sm')}</button>` : ''}</span></div>
        </div></div>
    </div>`);
}

// ── Gastos ──────────────────────────────────────────────────────────────────
async function cargarGastos(el) {
  const lista = $('[data-lista]', el);
  if (!lista) return;
  const q = { ...st.f };
  if (q.socio_id === 'caja') { delete q.socio_id; q.pagado_por = 'caja'; }
  try {
    const { rows, total } = await api.get('/api/finanzas/gastos', q);
    st.gastos = rows;
    const gestion = can('finanzas.gestionar');
    if (!rows.length) {
      dibujar(lista, html`<div class="card">${vacio({ icono: 'dollar', titulo: 'Sin gastos', texto: 'Registra cada pago del negocio: servidores, dominios, publicidad…',
        accion: gestion ? html`<button class="btn btn-primary" data-act="gasto-nuevo">${icon('plus', 'sm')} Registrar gasto</button>` : '' })}</div>`);
      return;
    }
    dibujar(lista, html`<div class="card"><div class="card-head"><h3>${rows.length} gasto(s)</h3><span class="small">Total: <b>${soles(total)}</b></span></div>
      <div class="table-wrap"><table class="table"><thead><tr><th>Fecha</th><th>Gasto</th><th>Categoría</th><th>Pagó</th><th class="num">Monto</th><th></th></tr></thead><tbody>
      ${rows.map(g => html`<tr>
        <td class="small nowrap">${fechaCorta(g.fecha)}</td>
        <td><div class="strong">${g.descripcion}</div><div class="xs muted">${[g.proveedor, METODOS[g.metodo]].filter(Boolean).join(' · ')}${g.notas ? ` · ${g.notas}` : ''}</div></td>
        <td class="small"><span class="badge"><span class="dot" style="background:${raw(g.categoria_color)}"></span>${g.categoria}</span></td>
        <td class="small">${g.pagado_por === 'caja' ? html`<span class="badge info">Caja</span>` : g.socio}</td>
        <td class="num small nowrap"><b>${soles(g.monto_pen)}</b>${g.moneda !== 'PEN' ? html`<div class="xs muted">${dinero(g.monto, g.moneda)} × ${g.tipo_cambio}</div>` : ''}</td>
        <td class="nowrap">${g.comprobante_url ? html`<a class="btn btn-ghost btn-xs btn-icon" href="${g.comprobante_url}" target="_blank" rel="noopener" aria-label="Comprobante">${icon('paperclip', 'sm')}</a>` : ''}
          ${gestion ? html`<button class="btn btn-ghost btn-xs btn-icon" data-act="gasto-editar" data-id="${g.id}" aria-label="Editar">${icon('edit', 'sm')}</button>
          <button class="btn btn-ghost btn-xs btn-icon" data-act="gasto-duplicar" data-id="${g.id}" aria-label="Duplicar" title="Registrar de nuevo (ej. el del próximo mes)">${icon('copy', 'sm')}</button>
          <button class="btn btn-ghost btn-xs btn-icon" data-act="gasto-borrar" data-id="${g.id}" aria-label="Eliminar">${icon('trash', 'sm')}</button>` : ''}</td></tr>`)}
      </tbody></table></div></div>`);
  } catch (e) { toastError(e); }
}

function formGasto(g = null) {
  const gestionSocios = st.socios.filter(s => Number(s.activo) || s.id === g?.socio_id);
  const v = g || { fecha: hoyISO(), moneda: 'PEN', pagado_por: gestionSocios.length ? 'socio' : 'caja', metodo: 'tarjeta', tipo_cambio: st.res?.caja?.tipo_cambio || '' };
  const editar = !!g?.id;
  const cats = st.cats.filter(c => Number(c.activo) || c.id === v.categoria_id);
  return modal({
    title: editar ? 'Editar gasto' : 'Registrar gasto', size: 'lg',
    body: html`<form class="form-grid" data-gasto novalidate>
      <label class="field span-2"><span>Descripción *</span><input class="input" name="descripcion" required maxlength="200" value="${v.descripcion || ''}" placeholder="Ej. Servidor VPS de diciembre"></label>
      <label class="field"><span>Categoría *</span><select class="select" name="categoria_id" required>${opciones(cats.map(c => [c.id, c.nombre]), v.categoria_id, { vacio: 'Elige…' })}</select></label>
      <label class="field"><span>Proveedor</span><input class="input" name="proveedor" maxlength="120" value="${v.proveedor || ''}" placeholder="Ej. Hostinger, Meta, Google"></label>
      <label class="field"><span>Fecha *</span><input class="input" type="date" name="fecha" required value="${v.fecha}" max="${hoyISO()}"></label>
      <label class="field"><span>Método</span><select class="select" name="metodo">${opciones(Object.entries(METODOS), v.metodo)}</select></label>
      <label class="field"><span>Moneda</span><select class="select" name="moneda">${opciones([['PEN', 'Soles (S/)'], ['USD', 'Dólares (US$)']], v.moneda)}</select></label>
      <label class="field"><span>Monto *</span><input class="input" type="number" name="monto" min="0.01" step="0.01" required value="${v.monto ?? ''}"></label>
      <label class="field" data-tc><span>Tipo de cambio del día *</span><input class="input" type="number" name="tipo_cambio" min="0.0001" step="0.0001" value="${v.moneda === 'USD' ? v.tipo_cambio : (st.res?.caja?.tipo_cambio || '')}"></label>
      <div class="field" data-tc><span>Equivale a</span><div class="kpi-value" style="font-size:18px;margin:6px 0 0" data-equiv>—</div></div>

      <div class="span-2 divider" style="margin:4px 0"></div>
      <div class="field span-2"><span>¿Con qué plata se pagó?</span><div class="seg" style="align-self:flex-start">
        <label style="display:contents"><input type="radio" name="pagado_por" value="socio" hidden ${v.pagado_por === 'socio' ? raw('checked') : ''}><button type="button" data-pp="socio">${icon('user', 'sm')} La puso un socio</button></label>
        <label style="display:contents"><input type="radio" name="pagado_por" value="caja" hidden ${v.pagado_por === 'caja' ? raw('checked') : ''}><button type="button" data-pp="caja">${icon('dollar', 'sm')} Salió de la caja</button></label></div>
        <span class="hint" data-pp-hint></span></div>
      <label class="field" data-socio><span>Socio que pagó *</span><select class="select" name="socio_id">${opciones(gestionSocios.map(s => [s.id, s.nombre]), v.socio_id, { vacio: 'Elige…' })}</select></label>
      <div data-socio></div>

      <label class="field span-2"><span>Notas</span><input class="input" name="notas" maxlength="500" value="${v.notas || ''}" placeholder="Opcional"></label>
      <label class="field span-2"><span>Comprobante (imagen o PDF)</span><input class="input" type="file" name="comprobante" accept="image/jpeg,image/png,image/webp,application/pdf">
        ${editar && v.comprobante_url ? html`<span class="hint"><a href="${v.comprobante_url}" target="_blank" rel="noopener">Ver el actual</a> · <label class="check" style="display:inline-flex"><input type="checkbox" name="quitar_comprobante" value="1"> Quitarlo</label></span>` : ''}</label>
    </form>`,
    foot: html`<button class="btn" data-close>Cancelar</button><button class="btn btn-primary" data-ok>${icon('check', 'sm')} ${editar ? 'Guardar cambios' : 'Registrar gasto'}</button>`,
    onMount: m => {
      const form = $('[data-gasto]', m.el);
      const pagadoPor = () => form.querySelector('[name="pagado_por"]:checked')?.value || 'socio';
      const actualizar = () => {
        const usd = form.moneda.value === 'USD';
        $$('[data-tc]', form).forEach(x => x.classList.toggle('hidden', !usd));
        form.tipo_cambio.required = usd;
        $('[data-equiv]', form).textContent = usd ? soles(Number(form.monto.value || 0) * Number(form.tipo_cambio.value || 0)) : '—';
        const pp = pagadoPor();
        $$('[data-pp]', form).forEach(b => b.classList.toggle('active', b.dataset.pp === pp));
        $$('[data-socio]', form).forEach(x => x.classList.toggle('hidden', pp !== 'socio'));
        form.socio_id.required = pp === 'socio';
        $('[data-pp-hint]', form).textContent = pp === 'socio' ? 'El negocio le queda debiendo este monto al socio hasta que se le devuelva.'
          : 'Se descuenta de la caja (lo cobrado a clientes). No genera deuda con nadie.';
      };
      form.addEventListener('click', e => { const b = e.target.closest('[data-pp]'); if (b) { form.querySelector(`[name="pagado_por"][value="${b.dataset.pp}"]`).checked = true; actualizar(); } });
      form.addEventListener('input', actualizar);
      form.addEventListener('change', actualizar);
      if (!gestionSocios.length) toast('Aún no hay socios: agrégalos en "Socios y categorías" para asignarles gastos.', 'info');
      actualizar();
      $('[data-ok]', m.el).addEventListener('click', e => conCarga(e.currentTarget, async () => {
        if (!form.reportValidity()) return;
        const fd = new FormData(form);
        if (!form.comprobante.files.length) fd.delete('comprobante');
        if (form.moneda.value !== 'USD') fd.delete('tipo_cambio');
        try {
          await api.form(editar ? 'PUT' : 'POST', editar ? `/api/finanzas/gastos/${g.id}` : '/api/finanzas/gastos', fd);
          toast(editar ? 'Gasto actualizado' : 'Gasto registrado'); m.close(true);
        } catch (err) { toastError(err); }
      }));
    },
  }).done;
}

// ── Devoluciones ────────────────────────────────────────────────────────────
async function pintarDevoluciones(cont) {
  const { rows } = await api.get('/api/finanzas/devoluciones');
  const gestion = can('finanzas.gestionar');
  const pendientes = st.socios.filter(s => s.pendiente > 0);
  dibujar(cont, html`
    <div class="row mb"><p class="small muted grow">Cada devolución sale de la caja y reduce lo que se le debe al socio.</p>
      ${gestion && pendientes.length ? html`<button class="btn btn-primary" data-act="devolver">${icon('plus', 'sm')} Registrar devolución</button>` : ''}</div>
    ${rows.length ? html`<div class="card"><div class="card-head"><h3>${rows.length} devolución(es)</h3><span class="small">Total: <b>${soles(rows.reduce((t, d) => t + d.monto, 0))}</b></span></div>
      <div class="table-wrap"><table class="table"><thead><tr><th>Fecha</th><th>Socio</th><th class="num">Monto</th><th>Método</th><th></th></tr></thead><tbody>
      ${rows.map(d => html`<tr><td class="small nowrap">${fechaCorta(d.fecha)}</td>
        <td><div class="strong">${d.socio}</div>${d.notas ? html`<div class="xs muted">${d.notas}</div>` : ''}</td>
        <td class="num small strong">${soles(d.monto)}</td>
        <td class="small">${METODOS[d.metodo] || d.metodo}${d.referencia ? html`<div class="xs muted">${d.referencia}</div>` : ''}</td>
        <td class="nowrap">${d.comprobante_url ? html`<a class="btn btn-ghost btn-xs btn-icon" href="${d.comprobante_url}" target="_blank" rel="noopener" aria-label="Comprobante">${icon('paperclip', 'sm')}</a>` : ''}
          ${gestion ? html`<button class="btn btn-ghost btn-xs btn-icon" data-act="dev-borrar" data-id="${d.id}" aria-label="Eliminar">${icon('trash', 'sm')}</button>` : ''}</td></tr>`)}
      </tbody></table></div></div>`
    : html`<div class="card">${vacio({ icono: 'refresh', titulo: 'Sin devoluciones', texto: pendientes.length ? 'Cuando haya caja, registra aquí lo que le devuelves a cada socio.' : 'No hay montos pendientes con los socios.' })}</div>`}`);
}

async function formDevolucion(socioId = null, montoSugerido = '') {
  if (!st.res) st.res = await api.get('/api/finanzas/resumen');
  const caja = st.res.caja.saldo;
  const socios = st.socios.filter(s => s.pendiente > 0);
  if (!socios.length) { toast('No hay montos pendientes con los socios.', 'info'); return false; }
  const ini = socios.find(s => s.id === socioId) || socios[0];
  return modal({
    title: 'Devolver a un socio', subtitle: `Caja disponible: ${soles(caja)}`,
    body: html`<form class="form-grid" data-dev novalidate>
      <label class="field"><span>Socio *</span><select class="select" name="socio_id">${opciones(socios.map(s => [s.id, `${s.nombre} · se le debe ${soles(s.pendiente)}`]), ini.id)}</select></label>
      <label class="field"><span>Monto (S/) *</span><input class="input" type="number" name="monto" min="0.01" step="0.01" required value="${montoSugerido || r2(Math.min(ini.pendiente, Math.max(0, caja))) || ''}"><span class="hint" data-hint></span></label>
      <label class="field"><span>Fecha</span><input class="input" type="date" name="fecha" value="${hoyISO()}" max="${hoyISO()}"></label>
      <label class="field"><span>Método</span><select class="select" name="metodo">${opciones(Object.entries(METODOS), 'transferencia')}</select></label>
      <label class="field"><span>Referencia</span><input class="input" name="referencia" maxlength="150" placeholder="N.° de operación"></label>
      <label class="field"><span>Nota</span><input class="input" name="notas" maxlength="300" placeholder="Opcional"></label>
      <label class="field span-2"><span>Comprobante (imagen o PDF)</span><input class="input" type="file" name="comprobante" accept="image/jpeg,image/png,image/webp,application/pdf"></label></form>`,
    foot: html`<button class="btn" data-close>Cancelar</button><button class="btn btn-primary" data-ok>${icon('check', 'sm')} Registrar devolución</button>`,
    onMount: m => {
      const form = $('[data-dev]', m.el);
      const hint = () => {
        const s = socios.find(x => x.id === Number(form.socio_id.value));
        const monto = Number(form.monto.value || 0);
        $('[data-hint]', form).textContent = monto > caja ? `Supera la caja disponible (${soles(caja)}).` : `Le quedaría pendiente ${soles(Math.max(0, s.pendiente - monto))}.`;
      };
      form.addEventListener('input', hint);
      form.socio_id.addEventListener('change', () => { const s = socios.find(x => x.id === Number(form.socio_id.value)); form.monto.value = r2(Math.min(s.pendiente, Math.max(0, caja))) || ''; hint(); });
      hint();
      $('[data-ok]', m.el).addEventListener('click', e => conCarga(e.currentTarget, async () => {
        if (!form.reportValidity()) return;
        const enviar = async forzar => {
          const fd = new FormData(form);
          if (!form.comprobante.files.length) fd.delete('comprobante');
          if (forzar) fd.set('forzar', '1');
          return api.form('POST', '/api/finanzas/devoluciones', fd);
        };
        try {
          try { await enviar(false); }
          catch (err) {
            if (err.codigo !== 'SIN_CAJA') throw err;
            if (!(await confirmar(`${err.message} ¿Registrarla igual? (por ejemplo, si cobraste algo que aún no registras)`, { titulo: 'La caja no alcanza', ok: 'Registrar igual' }))) return;
            await enviar(true);
          }
          toast('Devolución registrada'); m.close(true);
        } catch (err) { toastError(err); }
      }));
    },
  }).done;
}

// ── Socios y categorías ─────────────────────────────────────────────────────
function pintarAjustes(cont) {
  const gestion = can('finanzas.gestionar');
  dibujar(cont, html`<div class="grid c2">
    <div class="card"><div class="card-head"><div><h3>${icon('users', 'sm')} Socios</h3><div class="xs muted" style="margin-top:2px">Quienes ponen plata de su bolsillo para los gastos.</div></div>
      ${gestion ? html`<button class="btn btn-sm btn-primary" data-act="socio-nuevo">${icon('plus', 'sm')} Socio</button>` : ''}</div>
      ${st.socios.length ? st.socios.map(s => html`<div class="list-item"><div class="grow">
          <div class="strong">${s.nombre} ${Number(s.activo) ? '' : html`<span class="badge">Inactivo</span>`}</div>
          <div class="xs muted">${s.usuario_nombre ? `Usuario: ${s.usuario_nombre} · ` : ''}puso ${soles(s.aportado)} · pendiente ${soles(s.pendiente)}</div></div>
        ${gestion ? html`<button class="btn btn-ghost btn-xs btn-icon" data-act="socio-editar" data-id="${s.id}" aria-label="Editar">${icon('edit', 'sm')}</button>
          <button class="btn btn-ghost btn-xs btn-icon" data-act="socio-borrar" data-id="${s.id}" aria-label="Eliminar">${icon('trash', 'sm')}</button>` : ''}</div>`)
        : html`<div class="card-body small muted">Sin socios todavía.</div>`}</div>

    <div class="card"><div class="card-head"><div><h3>${icon('tag', 'sm')} Categorías de gasto</h3><div class="xs muted" style="margin-top:2px">Para agrupar los gastos en los reportes.</div></div>
      ${gestion ? html`<button class="btn btn-sm btn-primary" data-act="cat-nueva">${icon('plus', 'sm')} Categoría</button>` : ''}</div>
      ${st.cats.map(c => html`<div class="list-item"><span class="dot" style="background:${raw(c.color)};width:10px;height:10px;border-radius:50%;display:inline-block"></span><div class="grow">
          <div class="strong">${c.nombre} ${Number(c.activo) ? '' : html`<span class="badge">Inactiva</span>`}</div><div class="xs muted">${c.en_uso} gasto(s)</div></div>
        ${gestion ? html`<button class="btn btn-ghost btn-xs btn-icon" data-act="cat-editar" data-id="${c.id}" aria-label="Editar">${icon('edit', 'sm')}</button>
          <button class="btn btn-ghost btn-xs btn-icon" data-act="cat-borrar" data-id="${c.id}" aria-label="Eliminar">${icon('trash', 'sm')}</button>` : ''}</div>`)}</div>
  </div>`);
}

async function formSocio(s = null) {
  const us = await usuarios();
  return formModal({
    title: s ? `Editar ${s.nombre}` : 'Nuevo socio', size: 'sm',
    fields: html`<label class="field span-2"><span>Nombre *</span><input class="input" name="nombre" required maxlength="120" value="${s?.nombre || ''}"></label>
      <label class="field span-2"><span>Usuario del sistema</span><select class="select" name="usuario_id">${opciones(us, s?.usuario_id, { vacio: 'Ninguno' })}</select>
        <span class="hint">Opcional: solo para identificarlo.</span></label>
      ${s ? html`<label class="check span-2"><input type="checkbox" name="activo" ${Number(s.activo) ? raw('checked') : ''}> Activo</label>` : ''}`,
    onSubmit: async d => {
      if (s) await api.put(`/api/finanzas/socios/${s.id}`, { ...d, activo: d.activo ? 1 : 0 });
      else await api.post('/api/finanzas/socios', d);
      toast('Socio guardado');
    },
  }).done;
}

function formCategoria(c = null) {
  return formModal({
    title: c ? `Editar ${c.nombre}` : 'Nueva categoría', size: 'sm',
    fields: html`<label class="field span-2"><span>Nombre *</span><input class="input" name="nombre" required maxlength="80" value="${c?.nombre || ''}"></label>
      <label class="field"><span>Color</span><input class="input" type="color" name="color" value="${c?.color || '#64748b'}"></label>
      <label class="field"><span>Orden</span><input class="input" type="number" name="orden" min="0" value="${c?.orden ?? 0}"></label>
      ${c ? html`<label class="check span-2"><input type="checkbox" name="activo" ${Number(c.activo) ? raw('checked') : ''}> Activa</label>` : ''}`,
    onSubmit: async d => {
      if (c) await api.put(`/api/finanzas/categorias/${c.id}`, { ...d, activo: d.activo ? 1 : 0 });
      else await api.post('/api/finanzas/categorias', d);
      toast('Categoría guardada');
    },
  }).done;
}

function formTipoCambio() {
  return formModal({
    title: 'Tipo de cambio de referencia', size: 'sm',
    fields: html`<p class="small muted span-2">Se usa para pasar a soles los cobros a clientes en dólares. Los gastos en dólares guardan su propio tipo de cambio.</p>
      <label class="field span-2"><span>1 US$ = S/</span><input class="input" type="number" name="tipo_cambio" min="0.0001" step="0.0001" required value="${st.res?.caja?.tipo_cambio || ''}"></label>`,
    onSubmit: async d => { await api.put('/api/finanzas/tipo-cambio', d); toast('Tipo de cambio actualizado'); },
  }).done;
}
