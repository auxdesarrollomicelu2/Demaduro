import { Op } from 'sequelize'
import sequelize from '../config/database.js'
import { Order, OrderItem, Sede, Product } from '../models/index.js'
import { sendOrderEmail } from '../config/email.js'
import { isSedeOpen } from '../helpers/horarioHelper.js'
import { normalizeText } from '../helpers/textHelper.js'
import { saveOrder, type OrderRow } from './orderService.js'
import { syncNewOrder } from './ghlService.js'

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
  costo_domicilio?: number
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

/**
 * Hasta 3 nombres del menú que más se parecen al que escribió el cliente
 */
function suggestions(nombre: string, products: Product[]) {
  const words = normalizeText(nombre).split(' ').filter((word) => word.length > 2)
  const scored = new Map<string, number>()

  for (const product of products) {
    if (!product.disponible) continue
    const name = normalizeText(product.nombre)
    const score = words.filter((word) => name.includes(word)).length
    if (score > 0) scored.set(product.nombre, Math.max(score, scored.get(product.nombre) ?? 0))
  }

  return [...scored.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].length - b[0].length)
    .slice(0, 3)
    .map(([name]) => name)
}

function resolveProduct(item: WhatsappOrderItem, products: Product[]) {
  const byName = products.filter((product) => normalizeText(product.nombre) === normalizeText(item.nombre))
  if (byName.length === 0) {
    throw new WhatsappOrderError(409, 'PRODUCTO_NO_ENCONTRADO', `No encontramos "${item.nombre}" en el menú`, {
      producto: item.nombre,
      sugerencias: suggestions(item.nombre, products),
    })
  }

  const candidates = item.subcategoria
    ? byName.filter((product) => normalizeText(product.subcategoria ?? '') === normalizeText(item.subcategoria!))
    : byName
  const available = candidates.filter((product) => product.disponible)

  if (candidates.length > 0 && available.length === 0) {
    throw new WhatsappOrderError(409, 'PRODUCTO_NO_DISPONIBLE', `"${item.nombre}" no está disponible en este momento`, {
      producto: item.nombre,
    })
  }

  if (available.length !== 1) {
    throw new WhatsappOrderError(409, 'PRODUCTO_AMBIGUO', `"${item.nombre}" tiene varias opciones`, {
      producto: item.nombre,
      opciones: byName.filter((product) => product.disponible).map(productOption),
    })
  }

  return available[0]
}

/**
 * Valida la sede y los productos y calcula el pedido con los precios de la base de datos
 */
async function buildOrder(input: WhatsappOrderInput) {
  const sede = await Sede.findByPk(input.sede_id)
  if (!sede || !sede.activo) {
    throw new WhatsappOrderError(409, 'SEDE_NO_DISPONIBLE', 'La sede no está recibiendo pedidos')
  }
  if (!isSedeOpen(sede.horario)) {
    throw new WhatsappOrderError(409, 'SEDE_CERRADA', 'La sede está cerrada en este momento')
  }

  const products = await Product.findAll()
  const lines = input.productos.map((item) => {
    const product = resolveProduct(item, products)
    const precio = Number(product.precio)
    return { product, item, precio, subtotal: precio * item.cantidad }
  })

  const subtotal = lines.reduce((sum, line) => sum + line.subtotal, 0)
  const domicilioPorConfirmar = input.tipo_entrega === 'domicilio' && input.costo_domicilio === undefined
  const costoDomicilio = input.tipo_entrega === 'domicilio' ? (input.costo_domicilio ?? 0) : 0
  const total = subtotal + costoDomicilio

  const resumen = [
    `Pedido en ${sede.nombre}`,
    ...lines.map(({ product, item, subtotal }) => `${item.cantidad}x ${productLabel(product)}: ${money(subtotal)}`),
    `Subtotal: ${money(subtotal)}`,
    `Domicilio: ${input.tipo_entrega === 'recoger' ? 'Recoges en tienda' : domicilioPorConfirmar ? 'Por confirmar' : money(costoDomicilio)}`,
    `Total: ${money(total)}`,
  ].join('\n')

  return { sede, lines, subtotal, costoDomicilio, domicilioPorConfirmar, total, resumen }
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
  }
}

function sendEmail(order: Order, built: BuiltOrder, input: WhatsappOrderInput) {
  return sendOrderEmail(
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
    },
    built.sede.email_pedidos
  )
}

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
  if (duplicado) return data

  const pago = input.metodo_pago === 'transferencia' ? 'Transferencia (validar comprobante en el chat)' : 'Efectivo'
  const entrega =
    input.tipo_entrega === 'domicilio' ? `Domicilio: ${input.direccion_entrega}, ${input.barrio}` : 'Recoge en tienda'

  const [emailSent, ghlSync] = await Promise.all([
    sendEmail(order, built, input),
    syncNewOrder(input.contact_id, {
      sedeNombre: built.sede.nombre,
      tipoEntrega: input.tipo_entrega,
      detalle: [`Pedido ${order.codigo}`, built.resumen, entrega, `Pago: ${pago}`].join('\n'),
    }),
  ])
  data.ghl_sync = ghlSync

  if (!emailSent) {
    throw new WhatsappOrderError(500, 'CORREO_FALLIDO', 'El pedido se guardó, pero no pudimos avisar a la sede', data)
  }

  return data
}
