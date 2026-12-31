/**
 * Cambios en prueba: solo aplican a las sedes listadas en SEDES_PILOTO (ids separados por coma).
 * Para escalarlos a otra sede basta con agregar su id.
 */
export const isPilotSede = (sedeId: number) => (process.env.SEDES_PILOTO ?? '').split(',').map(Number).includes(sedeId)

// Sin llave ni QR no se puede exigir transferencia: la sede quedaría sin forma de recibir pedidos
export const soloTransferencia = (sede: { id: number; llave_breb?: string | null; qr_pago_url?: string | null }) =>
  isPilotSede(sede.id) && Boolean(sede.llave_breb || sede.qr_pago_url)

// Destinatario que recibe copia oculta de los pedidos de las sedes en prueba
export const copiaPruebas = (sedeId: number) => (isPilotSede(sedeId) ? process.env.CORREO_COPIA?.trim() || undefined : undefined)
