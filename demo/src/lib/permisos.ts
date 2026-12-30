// Qué rol puede hacer qué. Es el mismo criterio que exige_rol() en supabase/migrations/0003_funciones.sql
// y exigirRol() en netlify/functions: la pantalla solo esconde botones, la base es la que decide.

import type { Rol } from '../types'

export type Accion = 'APROBAR' | 'PAGAR' | 'CONTABILIZAR' | 'ANULAR_PAGO' | 'EDITAR_FLUJO' | 'CAMBIAR_FECHAS' | 'CARGAR_SALDOS' | 'CONFIRMAR_CUIT' | 'EDITAR_METODOS_PAGO' | 'APROBAR_DIA_FLUJO' | 'CORREGIR_FACTURA_XUBIO' | 'CAMBIAR_CATEGORIA' | 'MARCAR_YA_PAGADA'

const PERMISOS: Record<Accion, Rol[]> = {
  APROBAR: ['APROBADOR', 'ADMINISTRACION', 'ADMIN'],
  PAGAR: ['TESORERIA', 'ADMINISTRACION', 'ADMIN'],
  CONTABILIZAR: ['ADMINISTRACION', 'ADMIN'],
  ANULAR_PAGO: ['TESORERIA', 'ADMINISTRACION', 'ADMIN'],
  // Mover, eliminar y restaurar líneas, proyecciones, filas manuales, gastos del mes y fotos del Flujo. Como en el Apps Script, Tesorería también
  // (0064, vuelve a lo de antes de la 0048); Dirección solo mira.
  EDITAR_FLUJO: ['TESORERIA', 'ADMINISTRACION', 'CONTROLLER', 'ADMIN'],
  // Cambiar fechas de una factura (vencimiento, fecha de pago, saldo). Tesorería carga pagos pero no mueve fechas (0048).
  CAMBIAR_FECHAS: ['APROBADOR', 'ADMINISTRACION', 'ADMIN'],
  // Saldo manual / tenencia de una cuenta: es el punto de partida del Flujo (0048).
  CARGAR_SALDOS: ['ADMINISTRACION', 'ADMIN'],
  // Confirmar que el CUIT de un proveedor es el correcto para una empresa (control de CUIT, 0053).
  CONFIRMAR_CUIT: ['CONTROLLER', 'ADMIN'],
  // Con qué se paga una factura (0066). Tesorería también, como en el Apps Script (0071).
  EDITAR_METODOS_PAGO: ['APROBADOR', 'TESORERIA', 'ADMINISTRACION', 'ADMIN'],
  // Aprobar los egresos del día de una unidad en Consulta diaria (0072).
  APROBAR_DIA_FLUJO: ['RESPONSABLE_UNIDAD', 'ADMIN'],
  // Corregir una factura aprobada que Xubio rechazó, para volver a subirla (0073).
  CORREGIR_FACTURA_XUBIO: ['ADMINISTRACION', 'ADMIN'],
  // Categoría Vértice de una factura, pendiente o aprobada (0074). Tesorería la ve y filtra, no la cambia.
  CAMBIAR_CATEGORIA: ['APROBADOR', 'ADMINISTRACION', 'ADMIN'],
  // Registrar como pagada una factura ya aprobada, sin comprobante (0074).
  MARCAR_YA_PAGADA: ['ADMINISTRACION', 'ADMIN'],
}

export function puede(rol: Rol, accion: Accion): boolean {
  return PERMISOS[accion].includes(rol)
}
