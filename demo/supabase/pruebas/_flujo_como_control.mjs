// Desde 0048 Tesorería ya no modifica el Flujo ni los saldos (ajustar/restaurar líneas, proyecciones, filas manuales, gastos del mes,
// fotos, saldo manual). Las pruebas anteriores a 0048 usaban a la persona de Tesorería para prepararlas: este ayudante hace que esas
// llamadas salgan con una persona de rol CONTROLLER (con las mismas empresas), y todo lo demás sigue como Tesorería.
// Lo que Tesorería puede y no puede hacer lo prueba probar_0048.mjs.
const FLUJO = /\b(ajustar_linea_flujo|restaurar_linea_flujo|cambiar_proyeccion|cancelar_proyeccion|crear_proyeccion|marcar_fila_flujo|cargar_gastos_mes|sacar_foto_flujo_unidad|sacar_fotos_flujo)\s*\(/i
const SALDO = /\bregistrar_saldo\s*\(/i // el saldo manual lo cargan Administración y Admin (no Controller)
const EQUIVALENTE = {
  'teso@prueba.com': 'flujo.todas@prueba.com',
  'solober@prueba.com': 'flujo.ber@prueba.com',
  'soloind@prueba.com': 'flujo.ind@prueba.com',
}

export async function flujoComoControl(db) {
  await db.exec(`reset role`)
  await db.query(`select set_config('request.jwt.claims', '', false)`)
  await db.exec(`
    insert into usuarios (email, nombre, rol, todas_empresas) values
      ('flujo.todas@prueba.com', 'Controller (flujo)', 'CONTROLLER', true),
      ('flujo.ber@prueba.com', 'Controller Beratung (flujo)', 'CONTROLLER', false),
      ('flujo.admin@prueba.com', 'Admin (saldos)', 'ADMIN', true),
      ('flujo.ind@prueba.com', 'Controller India (flujo)', 'CONTROLLER', false) on conflict do nothing;
    insert into usuarios_empresas (email, empresa_id) values ('flujo.ber@prueba.com', 'beratung'), ('flujo.ind@prueba.com', 'india') on conflict do nothing;`)
  const q = db.query.bind(db)
  db.query = async (sql, ...resto) => {
    const saldo = typeof sql === 'string' && SALDO.test(sql)
    if (typeof sql === 'string' && (saldo || FLUJO.test(sql))) {
      const claims = (await q(`select current_setting('request.jwt.claims', true) c`)).rows[0].c
      const email = claims ? JSON.parse(claims).email : null
      const otro = email && (saldo ? 'flujo.admin@prueba.com' : EQUIVALENTE[email]) && (EQUIVALENTE[email] ? (saldo ? 'flujo.admin@prueba.com' : EQUIVALENTE[email]) : null)
      if (otro) {
        await q(`select set_config('request.jwt.claims', $1, false)`, [JSON.stringify({ email: otro })])
        try { return await q(sql, ...resto) } finally { await q(`select set_config('request.jwt.claims', $1, false)`, [claims]) }
      }
    }
    return q(sql, ...resto)
  }
}
