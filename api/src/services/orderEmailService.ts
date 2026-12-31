import { Op } from 'sequelize'
import { Order, OrderItem, Sede, Product } from '../models/index.js'
import { sendOrderEmail, type OrderEmailData, type OrderEmailLine } from '../config/email.js'
import { downloadFromR2 } from '../config/cloudflare.js'
import { copiaPruebas } from '../config/piloto.js'

// Un envío sin resultado después de este tiempo se considera perdido (ej. el servidor se reinició)
const STALE_AFTER_MS = 10 * 60 * 1000

const COMPLEMENT_GROUPS = ['Queso', 'Salsa', 'Topping', 'Adicion']

const CONTENT_TYPES: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  pdf: 'application/pdf',
}

/**
 * El seguimiento nunca debe tumbar un pedido: si no se puede guardar, solo se registra en el log
 */
async function track(orderId: number, values: Parameters<typeof Order.update>[0]) {
  try {
    await Order.update({ ...values, correo_actualizado_at: new Date() }, { where: { id: orderId } })
  } catch (error) {
    console.error(`❌ No se pudo guardar el estado del correo del pedido ${orderId}:`, error)
  }
}

/**
 * Envía el correo del pedido y deja el resultado en el pedido. Retorna si Azure aceptó el correo.
 */
export async function deliverOrderEmail(orderId: number, data: OrderEmailData, sedeEmail: string): Promise<boolean> {
  await track(orderId, {
    correo_estado: 'pendiente',
    correo_destinatario: sedeEmail,
    correo_intentos: Order.sequelize!.literal('correo_intentos + 1') as unknown as number,
    correo_error: null,
  })

  return sendOrderEmail(data, sedeEmail, (error) => {
    void track(orderId, error ? { correo_estado: 'fallido', correo_error: error.slice(0, 1000) } : { correo_estado: 'enviado', correo_error: null })
  })
}

/**
 * Reconstruye las líneas del correo. En los pedidos web los complementos se guardan justo después de su base.
 */
function emailLines(items: OrderItem[], isWhatsapp: boolean) {
  const lines: (OrderEmailLine & { isBase: boolean })[] = []

  for (const item of [...items].sort((a, b) => a.id - b.id)) {
    const product = item.get('product') as Product
    const previous = lines[lines.length - 1]

    if (!isWhatsapp && previous?.isBase && previous.cantidad === item.cantidad && COMPLEMENT_GROUPS.includes(product.subcategoria ?? '')) {
      previous.complementos.push(product.nombre)
      continue
    }

    lines.push({
      cantidad: item.cantidad,
      nombre: product.subcategoria ? `${product.nombre} (${product.subcategoria})` : product.nombre,
      complementos: [],
      observaciones: item.observaciones ?? undefined,
      isBase: product.subcategoria === 'Base',
    })
  }

  return lines
}

async function paymentProof(path: string) {
  const name = path.split('/').pop()!
  const extension = name.split('.').pop()!.toLowerCase()

  return {
    name,
    contentType: CONTENT_TYPES[extension] ?? 'application/octet-stream',
    buffer: await downloadFromR2(path),
  }
}

/**
 * Vuelve a enviar el correo de un pedido guardado al correo actual de la sede
 */
export async function resendOrderEmail(orderId: number, allowedSedeId?: number) {
  const order = await Order.findByPk(orderId, {
    include: [
      { model: Sede, as: 'sede' },
      { model: OrderItem, as: 'items', include: [{ model: Product, as: 'product' }] },
    ],
  })
  if (!order) return 'no-encontrado'
  if (allowedSedeId !== undefined && order.sede_id !== allowedSedeId) return 'otra-sede'

  const sede = order.get('sede') as Sede
  const isWhatsapp = Boolean(order.ghl_contact_id)
  const isWebTransfer = !isWhatsapp && order.metodo_pago === 'transferencia'

  let comprobante: OrderEmailData['comprobante']
  if (order.soporte_pago) {
    try {
      comprobante = await paymentProof(order.soporte_pago)
    } catch (error) {
      console.error(`❌ No se pudo descargar el comprobante del pedido ${order.codigo}:`, error)
      await track(order.id, { correo_estado: 'fallido', correo_error: 'No se pudo descargar el comprobante de R2' })
      return 'fallido'
    }
  }

  const accepted = await deliverOrderEmail(
    order.id,
    {
      codigo: order.codigo,
      tokenConfirmacion: order.token_confirmacion,
      sedeNombre: sede.nombre,
      fecha: order.created_at,
      tipoEntrega: order.tipo_entrega,
      clienteNombre: order.cliente_nombre,
      clienteTelefono: order.cliente_telefono,
      clienteEmail: order.cliente_email ?? undefined,
      barrio: order.barrio ?? undefined,
      tipoVivienda: order.tipo_vivienda ?? undefined,
      direccion: order.direccion_entrega ?? undefined,
      ubicacion: order.ubicacion_entrega ?? undefined,
      distanciaKm: order.distancia_km == null ? undefined : Number(order.distancia_km),
      notas: order.notas ?? undefined,
      lines: emailLines((order.get('items') as OrderItem[]) ?? [], isWhatsapp),
      subtotal: Number(order.subtotal),
      costoDomicilio: Number(order.costo_domicilio),
      domicilioPorConfirmar: order.domicilio_por_confirmar,
      total: Number(order.total),
      metodoPago: order.metodo_pago === 'transferencia' ? 'transferencia' : 'efectivo',
      comprobante,
      comprobanteNoDisponible: isWebTransfer && !comprobante,
      whatsapp: isWhatsapp,
      copia: copiaPruebas(sede.id),
    },
    sede.email_pedidos
  )

  return accepted ? 'aceptado' : 'fallido'
}

/**
 * Pedidos cuyo correo falló o quedó sin resultado, del más reciente al más antiguo
 */
export function getUnsentEmails(sedeId?: number) {
  return Order.findAll({
    where: {
      ...(sedeId === undefined ? {} : { sede_id: sedeId }),
      [Op.or]: [
        { correo_estado: 'fallido' },
        { correo_estado: 'pendiente', correo_actualizado_at: { [Op.lt]: new Date(Date.now() - STALE_AFTER_MS) } },
      ],
    },
    attributes: [
      'id',
      'codigo',
      'sede_id',
      'cliente_nombre',
      'cliente_telefono',
      'total',
      'estado',
      'correo_estado',
      'correo_destinatario',
      'correo_intentos',
      'correo_error',
      'correo_actualizado_at',
      'created_at',
    ],
    order: [['created_at', 'DESC']],
    limit: 100,
  })
}
