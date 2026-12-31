import { Op } from 'sequelize'
import sequelize from '../config/database.js'
import { Order, OrderItem, Sede, Product } from '../models/index.js'
import { deliverOrderEmail, resendOrderEmail } from './orderEmailService.js'
import { isSedeOpen } from '../helpers/horarioHelper.js'
import { normalizeText } from '../helpers/textHelper.js'
import { saveOrder, type OrderRow } from './orderService.js'
import { syncNewOrder } from './ghlService.js'
import { copiaPruebas, soloTransferencia } from '../config/piloto.js'
import { AddressNotFoundError, DeliveryError, OutOfCoverageError, quoteAddressDelivery } from './deliveryService.js'

const DUPLICATE_WINDOW_MS = 10 * 60 * 1000

export class WhatsappOrderError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public extra: Record<string, unknown> = {}
  ) {
    super(message)
  }
}

export interface WhatsappOrderItem {
  nombre: string
  subcategoria?: string
  cantidad: number
  observaciones?: string
}

export interface WhatsappOrderInput {
  sede_id: number
  tipo_entrega: 'domicilio' | 'recoger'
  metodo_pago: 'efectivo' | 'transferencia'
  cliente_nombre: string
  cliente_telefono: string
  barrio?: string
  direccion_entrega?: string
  notas?: string
  productos: WhatsappOrderItem[]
  contact_id?: string
}

const money = (value: number) => `$${value.toLocaleString('es-CO', { maximumFractionDigits: 0 })}`

const productLabel = (product: Product) => (product.subcategoria ? `${product.nombre} (${product.subcategoria})` : product.nombre)

const productOption = (product: Product) => ({
  nombre: product.nombre,
  categoria: product.categoria,
  subcategoria: product.subcategoria ?? null,
  precio: Number(product.precio),
})

const optionsText = (products: Product[]) =>
  products.map((product) => `${productLabel(product)} ${money(Number(product.precio))}`).join(', ')

// "Queso parmesano (fresco o gratinado)" también se reconoce como "Queso parmesano"
const withoutParentheses = (text: string) => normalizeText(text.replace(/\([^)]*\)/g, ' '))

/**
 * Hasta 3 productos del menú que más se parecen al que escribió el cliente
 */
function suggestions(nombre: string, products: Product[]) {
  const words = normalizeText(nombre).split(' ').filter((word) => word.length > 2)

  return products
    .filter((product) => product.disponible)
    .map((product) => ({ product, score: words.filter((word) => normalizeText(product.nombre).includes(word)).length }))
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || a.product.nombre.length - b.product.nombre.length)
    .slice(0, 3)
    .map(({ product }) => product)
}

function resolveProduct(item: WhatsappOrderItem, products: Product[]) {
  let byName = products.filter((product) => normalizeText(product.nombre) === normalizeText(item.nombre))
  if (byName.length === 0) {
    byName = products.filter((product) => withoutParentheses(product.nombre) === withoutParentheses(item.nombre))
  }
  if (byName.length === 0) {
    const similar = suggestions(item.nombre, products)
    throw new WhatsappOrderError(
      409,
      'PRODUCTO_NO_ENCONTRADO',
      `No tenemos "${item.nombre}" en el menú.${similar.length ? ` Opciones parecidas: ${optionsText(similar)}.` : ''}`,
      { producto: item.nombre, sugerencias: similar.map(productOption) }
    )
  }

  // La subcategoría solo distingue versiones de un mismo producto; si hay una sola versión se ignora
  const candidates = item.subcategoria && byName.length > 1
    ? byName.filter((product) => normalizeText(product.subcategoria ?? '') === normalizeText(item.subcategoria!))
    : byName
  const available = candidates.filter((product) => product.disponible)

  if (candidates.length > 0 && available.length === 0) {
    throw new WhatsappOrderError(409, 'PRODUCTO_NO_DISPONIBLE', `"${item.nombre}" no está disponible en este momento.`, {
      producto: item.nombre,
    })
  }

  if (available.length !== 1) {
    const options = byName.filter((product) => product.disponible)
    throw new WhatsappOrderError(
      409,
      'PRODUCTO_AMBIGUO',
      `"${item.nombre}" tiene varias opciones: ${optionsText(options)}. Envía la elegida en subcategoria.`,
      { producto: item.nombre, opciones: options.map(productOption) }
    )
  }

  return available[0]
}

/**
 * Domicilio por distancia desde la sede. Si Google no responde, el valor queda por confirmar con la sede.
 */
async function quoteDelivery(sede: Sede, input: WhatsappOrderInput) {
  try {
    return await quoteAddressDelivery(sede, input.direccion_entrega!, input.barrio!)
  } catch (error) {
    if (error instanceof AddressNotFoundError) {
      throw new WhatsappOrderError(
        409,
        'DIRECCION_NO_UBICADA',
        'No logramos ubicar la dirección. Pide al cliente la dirección completa con calle o carrera y número (ej. Cra 70 #44-20) y el barrio.',
        { direccion: input.direccion_entrega, barrio: input.barrio }
      )
    }
    if (error instanceof OutOfCoverageError) {
      throw new WhatsappOrderError(
        409,
        'FUERA_DE_COBERTURA',
        `La dirección está a ${error.distanciaKm.toLocaleString('es-CO')} km de la sede y el domicilio llega hasta ${error.coberturaKm.toLocaleString('es-CO')} km. Ofrece al cliente recoger en tienda.`,
        { distancia_km: error.distanciaKm, cobertura_km: error.coberturaKm }
      )
    }
    if (error instanceof DeliveryError) return null
    throw error
  }
}

/**
 * Valida la sede y los productos y calcula el pedido con los precios de la base de datos
 */
async function buildOrder(input: WhatsappOrderInput) {
  const sede = await Sede.findByPk(input.sede_id)
  if (!sede || !sede.activo) {
    throw new WhatsappOrderError(409, 'SEDE_NO_DISPONIBLE', 'La sede no está recibiendo pedidos.')
  }
  if (!isSedeOpen(sede.horario)) {
    throw new WhatsappOrderError(409, 'SEDE_CERRADA', `La sede está cerrada en este momento. Horario: ${sede.horario ?? 'sin horario registrado'}.`)
  }

  const exigeTransferencia = soloTransferencia(sede)
  const llaveBreb = exigeTransferencia ? sede.llave_breb : undefined
  if (input.metodo_pago === 'efectivo' && exigeTransferencia) {
    throw new WhatsappOrderError(
      409,
      'SOLO_TRANSFERENCIA',
      `En esta sede el pago es solo por transferencia Bre-B${llaveBreb ? ` a la llave ${llaveBreb}` : ''}.`,
      llaveBreb ? { llave_breb: llaveBreb } : {}
    )
  }

  const products = await Product.findAll()
  const lines = input.productos.map((item) => {
    const product = resolveProduct(item, products)
    const precio = Number(product.precio)
    return { product, item, precio, subtotal: precio * item.cantidad }
  })

  const subtotal = lines.reduce((sum, line) => sum + line.subtotal, 0)
  const delivery = input.tipo_entrega === 'domicilio' ? await quoteDelivery(sede, input) : null
  const domicilioPorConfirmar = input.tipo_entrega === 'domicilio' && !delivery
  const costoDomicilio = delivery?.costo_domicilio ?? 0
  const total = subtotal + costoDomicilio

  const domicilio =
    input.tipo_entrega === 'recoger'
      ? 'Recoges en tienda'
      : delivery
        ? `${money(costoDomicilio)} (${delivery.distancia_km.toLocaleString('es-CO')} km)`
        : 'Por confirmar'

  const resumen = [
    `Pedido en ${sede.nombre}`,
    ...lines.map(({ product, item, subtotal }) => `${item.cantidad}x ${productLabel(product)}: ${money(subtotal)}`),
    `Subtotal: ${money(subtotal)}`,
    `Domicilio: ${domicilio}`,
    `Total: ${money(total)}`,
    ...(llaveBreb ? [`Llave Bre-B para la transferencia: ${llaveBreb}`] : []),
  ].join('\n')

  return { sede, lines, subtotal, delivery, costoDomicilio, domicilioPorConfirmar, total, resumen, llaveBreb }
}

type BuiltOrder = Awaited<ReturnType<typeof buildOrder>>

const itemsSignature = (items: { product_id: number; cantidad: number }[]) =>
  items
    .map((item) => `${item.product_id}x${item.cantidad}`)
    .sort()
    .join(',')

export async function quoteWhatsappOrder(input: WhatsappOrderInput) {
  const order = await buildOrder(input)

  return {
    sede: order.sede.nombre,
    items: order.lines.map(({ product, item, precio, subtotal }) => ({
      nombre: productLabel(product),
      cantidad: item.cantidad,
      precio_unitario: precio,
      subtotal,
    })),
    subtotal: order.subtotal,
    costo_domicilio: order.costoDomicilio,
    domicilio_por_confirmar: order.domicilioPorConfirmar,
    total: order.total,
    resumen: order.resumen,
    ...(order.llaveBreb ? { llave_breb: order.llaveBreb } : {}),
  }
}

function sendEmail(order: Order, built: BuiltOrder, input: WhatsappOrderInput) {
  return deliverOrderEmail(
    order.id,
    {
      codigo: order.codigo,
      tokenConfirmacion: order.token_confirmacion,
      sedeNombre: built.sede.nombre,
      fecha: order.created_at ?? new Date(),
      tipoEntrega: input.tipo_entrega,
      clienteNombre: input.cliente_nombre,
      clienteTelefono: input.cliente_telefono,
      barrio: input.barrio,
      direccion: input.direccion_entrega,
      ubicacion: built.delivery?.ubicacion,
      distanciaKm: built.delivery?.distancia_km,
      notas: input.notas,
      lines: built.lines.map(({ product, item }) => ({
        cantidad: item.cantidad,
        nombre: productLabel(product),
        complementos: [],
        observaciones: item.observaciones,
      })),
      subtotal: built.subtotal,
      costoDomicilio: built.costoDomicilio,
      domicilioPorConfirmar: built.domicilioPorConfirmar,
      total: built.total,
      metodoPago: input.metodo_pago,
      whatsapp: true,
      copia: copiaPruebas(built.sede.id),
    },
    built.sede.email_pedidos
  )
}

const emailError = (codigo: string, data: Record<string, unknown>) =>
  new WhatsappOrderError(500, 'CORREO_FALLIDO', `El pedido ${codigo} se guardó, pero no pudimos avisar a la sede.`, data)

export async function createWhatsappOrder(input: WhatsappOrderInput & { contact_id: string }) {
  const built = await buildOrder(input)
  const rows: OrderRow[] = built.lines.map(({ product, item, precio, subtotal }) => ({
    product_id: product.id,
    cantidad: item.cantidad,
    precio_unitario: precio,
    subtotal,
    observaciones: item.observaciones,
  }))
  const signature = itemsSignature(rows)

  const { order, duplicado } = await sequelize.transaction(async (transaction) => {
    // Evita que dos solicitudes simultáneas del mismo contacto creen el pedido dos veces
    await sequelize.query('SELECT pg_advisory_xact_lock(hashtext(:key))', {
      replacements: { key: `whatsapp:${input.contact_id}` },
      transaction,
    })

    const recent = await Order.findAll({
      where: {
        ghl_contact_id: input.contact_id,
        sede_id: built.sede.id,
        total: built.total,
        created_at: { [Op.gt]: new Date(Date.now() - DUPLICATE_WINDOW_MS) },
      },
      include: [{ model: OrderItem, as: 'items' }],
      transaction,
    })
    const existing = recent.find((order) => itemsSignature((order.get('items') as OrderItem[]) ?? []) === signature)
    if (existing) return { order: existing, duplicado: true }

    const created = await saveOrder(
      built.sede.id,
      rows,
      async () => ({
        tipo_entrega: input.tipo_entrega,
        cliente_nombre: input.cliente_nombre,
        cliente_telefono: input.cliente_telefono,
        barrio: input.barrio,
        direccion_entrega: input.direccion_entrega,
        ubicacion_entrega: built.delivery?.ubicacion,
        distancia_km: built.delivery?.distancia_km,
        subtotal: built.subtotal,
        costo_domicilio: built.costoDomicilio,
        domicilio_por_confirmar: built.domicilioPorConfirmar,
        total: built.total,
        metodo_pago: input.metodo_pago,
        notas: input.notas,
        ghl_contact_id: input.contact_id,
      }),
      transaction
    )
    return { order: created, duplicado: false }
  })

  const data = { codigo: order.codigo, total: Number(order.total), duplicado, ghl_sync: false }
  if (duplicado) {
    // El bot reintenta un pedido cuyo correo no salió: sin reenviarlo la sede no se enteraría
    const sinAviso = order.correo_estado === 'fallido' && order.estado === 'pendiente'
    if (sinAviso && (await resendOrderEmail(order.id)) !== 'aceptado') throw emailError(order.codigo, data)
    return data
  }

  const detalle = [
    `Pedido ${order.codigo}`,
    built.resumen,
    ...(input.tipo_entrega === 'domicilio' ? [`Dirección: ${input.direccion_entrega}, ${input.barrio}`] : []),
    `Pago: ${input.metodo_pago === 'transferencia' ? 'Transferencia (validar comprobante en el chat)' : 'Efectivo'}`,
  ].join('\n')

  const [emailSent, ghlSync] = await Promise.all([
    sendEmail(order, built, input),
    syncNewOrder(input.contact_id, { sedeNombre: built.sede.nombre, tipoEntrega: input.tipo_entrega, detalle }),
  ])
  data.ghl_sync = ghlSync

  if (!emailSent) throw emailError(order.codigo, data)

  return data
}
