import type { Request, Response } from 'express'
import * as orderService from '../services/orderService.js'
import * as deliveryService from '../services/deliveryService.js'
import * as orderEmailService from '../services/orderEmailService.js'
import * as whatsappOrderService from '../services/whatsappOrderService.js'
import type { CreateOrderInput, CreateOrderItemInput } from '../types/index.js'

const optionalText = (value: unknown, maxLength: number) =>
  typeof value === 'string' && value.trim() ? value.trim().slice(0, maxLength) : undefined

/**
 * Valida y normaliza el pedido recibido como multipart/form-data. Retorna el mensaje de error si es inválido.
 */
function parseOrderInput(body: Record<string, unknown>): CreateOrderInput | string {
  const sedeId = Number(body.sede_id)
  const tipoEntrega = body.tipo_entrega
  const metodoPago = body.metodo_pago
  const nombre = optionalText(body.cliente_nombre, 200)
  const telefono = typeof body.cliente_telefono === 'string' ? body.cliente_telefono.replace(/\D/g, '') : ''
  const barrio = optionalText(body.barrio, 100)
  const tipoVivienda = optionalText(body.tipo_vivienda, 30)
  const direccion = optionalText(body.direccion_entrega, 500)
  const cotizacion = optionalText(body.cotizacion_domicilio, 1000)

  if (!Number.isInteger(sedeId) || sedeId <= 0) return 'Sede inválida'
  if (tipoEntrega !== 'domicilio' && tipoEntrega !== 'recoger') return 'Tipo de entrega inválido'
  if (metodoPago !== 'efectivo' && metodoPago !== 'transferencia') return 'Método de pago inválido'
  if (!nombre) return 'El nombre es requerido'
  if (!/^573\d{9}$/.test(telefono)) return 'Teléfono inválido'
  if (tipoEntrega === 'domicilio' && (!barrio || !tipoVivienda || !direccion)) {
    return 'Barrio, tipo de vivienda y dirección son requeridos para domicilio'
  }
  if (tipoEntrega === 'domicilio' && !cotizacion) return 'Confirma tu ubicación para calcular el domicilio'

  let rawItems: unknown
  try {
    rawItems = JSON.parse(String(body.items))
  } catch {
    return 'Productos inválidos'
  }
  if (!Array.isArray(rawItems) || rawItems.length === 0) return 'Debe agregar al menos un producto al pedido'

  const items: CreateOrderItemInput[] = []
  for (const raw of rawItems as Record<string, unknown>[]) {
    const productId = Number(raw?.product_id)
    const cantidad = Number(raw?.cantidad)
    const complementos = Array.isArray(raw?.complementos) ? raw.complementos.map(Number) : []

    const valid =
      Number.isInteger(productId) &&
      productId > 0 &&
      Number.isInteger(cantidad) &&
      cantidad >= 1 &&
      cantidad <= 99 &&
      complementos.every((id) => Number.isInteger(id) && id > 0)
    if (!valid) return 'Productos inválidos'

    items.push({ product_id: productId, cantidad, observaciones: optionalText(raw.observaciones, 200), complementos })
  }

  return {
    sede_id: sedeId,
    tipo_entrega: tipoEntrega,
    cliente_nombre: nombre,
    cliente_telefono: telefono,
    cliente_email: optionalText(body.cliente_email, 100),
    barrio: tipoEntrega === 'domicilio' ? barrio : undefined,
    tipo_vivienda: tipoEntrega === 'domicilio' ? tipoVivienda : undefined,
    direccion_entrega: tipoEntrega === 'domicilio' ? direccion : undefined,
    cotizacion_domicilio: tipoEntrega === 'domicilio' ? cotizacion : undefined,
    notas: optionalText(body.notas, 500),
    metodo_pago: metodoPago,
    items,
  }
}

/**
 * POST /api/orders/cotizar-domicilio
 * Calcula el valor del domicilio desde la sede hasta el punto confirmado por el cliente
 */
export async function quoteDelivery(req: Request, res: Response) {
  try {
    const sedeId = Number(req.body?.sede_id)
    const { lat, lng } = req.body ?? {}

    if (!Number.isInteger(sedeId) || sedeId <= 0) {
      return res.status(400).json({ success: false, error: 'Sede inválida' })
    }
    if (!deliveryService.isValidColombiaLocation(lat, lng)) {
      return res.status(400).json({ success: false, error: 'Elige un punto de entrega en Colombia' })
    }

    const quote = await deliveryService.quoteDelivery(sedeId, lat, lng as number)
    return res.json({ success: true, data: quote })
  } catch (error) {
    if (error instanceof deliveryService.DeliveryError) {
      return res.status(422).json({ success: false, error: error.message })
    }

    console.error('Error quoting delivery:', error)
    return res.status(500).json({ success: false, error: 'No pudimos calcular tu domicilio' })
  }
}

/**
 * POST /api/orders
 * Create a new order
 */
export async function createOrder(req: Request, res: Response) {
  try {
    const input = parseOrderInput(req.body)
    if (typeof input === 'string') {
      return res.status(400).json({ success: false, error: input })
    }

    if (input.metodo_pago === 'transferencia' && !req.file) {
      return res.status(400).json({ success: false, error: 'Adjunta el comprobante de la transferencia' })
    }

    const comprobante = req.file && {
      buffer: req.file.buffer,
      originalName: req.file.originalname,
      mimeType: req.file.mimetype,
    }

    const result = await orderService.createOrder(input, comprobante)

    return res.status(201).json({
      success: true,
      message: 'Pedido creado exitosamente',
      data: result,
    })
  } catch (error) {
    if (error instanceof orderService.OrderError) {
      return res.status(409).json({ success: false, error: error.message })
    }

    console.error('Error creating order:', error)
    return res.status(500).json({
      success: false,
      error: 'Error al crear el pedido',
    })
  }
}

/**
 * Valida el pedido JSON que envía el agente de GoHighLevel. Retorna el mensaje de error si faltan datos.
 */
function parseWhatsappOrderInput(body: Record<string, unknown>): whatsappOrderService.WhatsappOrderInput | string {
  const sedeId = Number(body.sede_id)
  const tipoEntrega = body.tipo_entrega
  const metodoPago = body.metodo_pago
  const nombre = optionalText(body.cliente_nombre, 200)
  const barrio = optionalText(body.barrio, 100)
  const direccion = optionalText(body.direccion_entrega, 500)

  if (!Number.isInteger(sedeId) || sedeId <= 0) return 'Falta la sede'
  if (tipoEntrega !== 'domicilio' && tipoEntrega !== 'recoger') return 'Falta el tipo de entrega (domicilio o recoger)'
  if (metodoPago !== 'efectivo' && metodoPago !== 'transferencia') return 'Falta el método de pago (efectivo o transferencia)'
  if (!nombre) return 'Falta el nombre del cliente'
  if (tipoEntrega === 'domicilio' && (!barrio || !direccion)) return 'Faltan el barrio y la dirección del domicilio'

  const rawItems = Array.isArray(body.productos) ? (body.productos as Record<string, unknown>[]) : []
  if (rawItems.length === 0) return 'Faltan los productos del pedido'

  const productos: whatsappOrderService.WhatsappOrderItem[] = []
  for (const raw of rawItems) {
    const itemNombre = optionalText(raw?.nombre, 200)
    const cantidad = Number(raw?.cantidad)
    if (!itemNombre || !Number.isInteger(cantidad) || cantidad < 1 || cantidad > 99) return 'Cada producto necesita nombre y cantidad'
    productos.push({
      nombre: itemNombre,
      subcategoria: optionalText(raw.subcategoria, 50),
      cantidad,
      observaciones: optionalText(raw.observaciones, 200),
    })
  }

  return {
    sede_id: sedeId,
    tipo_entrega: tipoEntrega,
    metodo_pago: metodoPago,
    cliente_nombre: nombre,
    cliente_telefono: typeof body.cliente_telefono === 'string' ? body.cliente_telefono.replace(/\D/g, '') : '',
    barrio: tipoEntrega === 'domicilio' ? barrio : undefined,
    direccion_entrega: tipoEntrega === 'domicilio' ? direccion : undefined,
    notas: optionalText(body.notas, 500),
    productos,
    contact_id: optionalText(body.contact_id, 50),
  }
}

/**
 * Responde al agente y deja una línea en el log por cada llamada.
 * Los errores de negocio van con HTTP 200 y success false: con un 4xx GoHighLevel marca la llamada como fallida y el bot no recibe el mensaje.
 */
function sendWhatsappResponse(req: Request, res: Response, status: number, body: { success: boolean; error?: string; [key: string]: unknown }) {
  const contactId = typeof req.body?.contact_id === 'string' && req.body.contact_id ? req.body.contact_id : '-'
  console.log(`[whatsapp] ${req.path} ${status} ${body.error ?? 'OK'} contact=${contactId} ${describeWhatsappRequest(req.body)}`)
  return res.status(status).json(body)
}

/**
 * Productos y nombres de campos que envió el agente, sin datos del cliente
 */
function describeWhatsappRequest(body: unknown) {
  if (!body || typeof body !== 'object') return 'cuerpo=vacío'
  const { productos } = body as Record<string, unknown>

  const items = Array.isArray(productos)
    ? productos
        .map((raw: Record<string, unknown> | null) => `${raw?.nombre ?? '?'}|${raw?.subcategoria || '-'} x${raw?.cantidad ?? '?'}`)
        .join(', ')
    : `(${typeof productos}) ${String(productos ?? '')}`

  return `productos=[${items.slice(0, 500)}] campos=${Object.keys(body).join(',')}`
}

function sendWhatsappError(req: Request, res: Response, error: unknown, context: string) {
  if (error instanceof whatsappOrderService.WhatsappOrderError) {
    if (error.status >= 500) console.error(`${context}: ${error.code}`, error.extra)
    return sendWhatsappResponse(req, res, 200, { success: false, error: error.code, mensaje: error.message, ...error.extra })
  }

  console.error(`${context}:`, error)
  return sendWhatsappResponse(req, res, 500, { success: false, error: 'ERROR_INTERNO', mensaje: 'No pudimos procesar el pedido' })
}

function validateWhatsappRequest(req: Request, res: Response) {
  const input = parseWhatsappOrderInput(req.body ?? {})
  if (typeof input === 'string') {
    sendWhatsappResponse(req, res, 200, { success: false, error: 'DATOS_INCOMPLETOS', mensaje: input })
    return null
  }

  // GHL puede enviar el celular sin el 57
  if (/^3\d{9}$/.test(input.cliente_telefono)) input.cliente_telefono = `57${input.cliente_telefono}`
  if (!/^573\d{9}$/.test(input.cliente_telefono)) {
    sendWhatsappResponse(req, res, 200, { success: false, error: 'TELEFONO_INVALIDO', mensaje: 'El celular debe ser colombiano de 10 dígitos' })
    return null
  }

  return input
}

/**
 * POST /api/orders/whatsapp/cotizar
 * Calcula el pedido del agente de WhatsApp sin guardarlo
 */
export async function quoteWhatsappOrder(req: Request, res: Response) {
  const input = validateWhatsappRequest(req, res)
  if (!input) return

  try {
    const data = await whatsappOrderService.quoteWhatsappOrder(input)
    return sendWhatsappResponse(req, res, 200, { success: true, data })
  } catch (error) {
    return sendWhatsappError(req, res, error, 'Error quoting WhatsApp order')
  }
}

/**
 * POST /api/orders/whatsapp
 * Crea el pedido tomado por el agente de WhatsApp y avisa a la sede
 */
export async function createWhatsappOrder(req: Request, res: Response) {
  const input = validateWhatsappRequest(req, res)
  if (!input) return

  const contactId = input.contact_id
  if (!contactId) {
    return sendWhatsappResponse(req, res, 200, { success: false, error: 'DATOS_INCOMPLETOS', mensaje: 'Falta el contact_id del contacto' })
  }

  try {
    const data = await whatsappOrderService.createWhatsappOrder({ ...input, contact_id: contactId })
    return sendWhatsappResponse(req, res, data.duplicado ? 200 : 201, { success: true, data })
  } catch (error) {
    return sendWhatsappError(req, res, error, 'Error creating WhatsApp order')
  }
}

const INVALID_CONFIRMATION_LINK ='El enlace de confirmación no es válido'

/**
 * GET /api/orders/confirmacion/:codigo?token=
 * Resumen del pedido para el botón "Confirmar pedido" del correo
 */
export async function getOrderConfirmation(req: Request, res: Response) {
  try {
    const token = typeof req.query.token === 'string' ? req.query.token : ''
    const order = token ? await orderService.getOrderConfirmation(req.params.codigo, token) : null

    if (!order) {
      return res.status(404).json({ success: false, error: INVALID_CONFIRMATION_LINK })
    }

    return res.json({ success: true, data: order })
  } catch (error) {
    console.error('Error getting order confirmation:', error)
    return res.status(500).json({ success: false, error: 'Error al obtener el pedido' })
  }
}

/**
 * POST /api/orders/confirmacion/:codigo
 * La sede confirma que recibió el pedido
 */
export async function confirmOrder(req: Request, res: Response) {
  try {
    const token = typeof req.body?.token === 'string' ? req.body.token : ''
    const order = token ? await orderService.confirmOrder(req.params.codigo, token) : null

    if (!order) {
      return res.status(404).json({ success: false, error: INVALID_CONFIRMATION_LINK })
    }

    return res.json({ success: true, message: 'Pedido confirmado', data: order })
  } catch (error) {
    console.error('Error confirming order:', error)
    return res.status(500).json({ success: false, error: 'Error al confirmar el pedido' })
  }
}

const NO_SEDE = 'Usuario no asignado a ninguna sede'
const OTHER_SEDE = 'No tiene permisos para acceder a esta sede'

/**
 * Sede a la que se limita el usuario: undefined para admin (todas), null si no puede ver ninguna
 */
function allowedSedeId(req: Request) {
  if (req.userData?.rol === 'admin') return undefined
  return req.userData?.sedeId ?? null
}

/**
 * GET /api/orders/:id
 * Get order by ID
 */
export async function getOrderById(req: Request, res: Response) {
  try {
    const { id } = req.params
    const sedeId = allowedSedeId(req)
    if (sedeId === null) return res.status(403).json({ success: false, error: NO_SEDE })

    const order = await orderService.getOrderById(id)

    if (!order) {
      return res.status(404).json({
        success: false,
        error: 'Pedido no encontrado',
      })
    }
    if (sedeId !== undefined && order.sede_id !== sedeId) {
      return res.status(403).json({ success: false, error: OTHER_SEDE })
    }

    return res.json({
      success: true,
      data: order,
    })
  } catch (error) {
    console.error('Error getting order:', error)
    return res.status(500).json({
      success: false,
      error: 'Error al obtener el pedido',
    })
  }
}

/**
 * GET /api/orders
 * Get all orders with filters
 */
export async function getOrders(req: Request, res: Response) {
  try {
    const sedeId = allowedSedeId(req)
    if (sedeId === null) return res.status(403).json({ success: false, error: NO_SEDE })

    const requestedSedeId = req.query.sede_id ? Number(req.query.sede_id) : undefined
    if (sedeId !== undefined && requestedSedeId !== undefined && requestedSedeId !== sedeId) {
      return res.status(403).json({ success: false, error: OTHER_SEDE })
    }

    const filters = {
      // Un vendedor solo ve los pedidos de su sede
      sede_id: sedeId ?? requestedSedeId,
      estado: req.query.estado as string,
      fecha: req.query.fecha as string,
      limit: req.query.limit ? parseInt(req.query.limit as string) : undefined,
    }

    const orders = await orderService.getOrders(filters)

    return res.json({
      success: true,
      data: orders,
      count: orders.length,
      filters,
    })
  } catch (error) {
    console.error('Error getting orders:', error)
    return res.status(500).json({
      success: false,
      error: 'Error al obtener pedidos',
    })
  }
}

/**
 * PATCH /api/orders/:id/status
 * Update order status
 */
export async function updateOrderStatus(req: Request, res: Response) {
  try {
    const { id } = req.params
    const { estado } = req.body

    if (!estado) {
      return res.status(400).json({
        success: false,
        error: 'Estado es requerido',
      })
    }

    const validStatuses = ['pendiente', 'confirmado', 'preparando', 'entregado', 'cancelado']
    if (!validStatuses.includes(estado)) {
      return res.status(400).json({
        success: false,
        error: `Estado inválido. Debe ser: ${validStatuses.join(', ')}`,
      })
    }

    const sedeId = allowedSedeId(req)
    if (sedeId === null) return res.status(403).json({ success: false, error: NO_SEDE })

    const order = await orderService.updateOrderStatus(id, estado, sedeId)

    if (order === 'otra-sede') return res.status(403).json({ success: false, error: OTHER_SEDE })
    if (!order) {
      return res.status(404).json({
        success: false,
        error: 'Pedido no encontrado',
      })
    }

    return res.json({
      success: true,
      message: 'Estado actualizado exitosamente',
      data: order,
    })
  } catch (error) {
    console.error('Error updating order status:', error)
    return res.status(500).json({
      success: false,
      error: 'Error al actualizar estado del pedido',
    })
  }
}

/**
 * GET /api/orders/sede/:sedeId
 * Get orders by sede
 */
export async function getOrdersBySede(req: Request, res: Response) {
  try {
    const sedeId = Number(req.params.sedeId)
    const { estado, limit } = req.query

    if (!Number.isInteger(sedeId) || sedeId <= 0) {
      return res.status(400).json({
        success: false,
        error: 'ID de sede inválido',
      })
    }

    // Si es vendedor, verificar que sea de su sede
    if (req.userData && req.userData.rol === 'vendedorTienda') {
      if (req.userData.sedeId !== sedeId) {
        return res.status(403).json({
          success: false,
          error: 'No tiene permisos para ver pedidos de esta sede',
        })
      }
    }

    const orders = await orderService.getOrdersBySede(sedeId, {
      estado: estado as string,
      limit: limit ? parseInt(limit as string) : undefined,
    })

    return res.json({
      success: true,
      data: orders,
      count: orders.length,
      sede_id: sedeId,
    })
  } catch (error) {
    console.error('Error getting orders by sede:', error)
    return res.status(500).json({
      success: false,
      error: 'Error al obtener pedidos de la sede',
    })
  }
}

/**
 * GET /api/orders/correos-pendientes
 * Pedidos cuyo correo a la sede no se ha enviado
 */
export async function getUnsentEmails(req: Request, res: Response) {
  try {
    const sedeId = allowedSedeId(req)
    if (sedeId === null) {
      return res.status(403).json({ success: false, error: NO_SEDE })
    }

    const orders = await orderEmailService.getUnsentEmails(sedeId)
    return res.json({ success: true, data: orders, count: orders.length })
  } catch (error) {
    console.error('Error getting unsent emails:', error)
    return res.status(500).json({ success: false, error: 'Error al consultar los correos pendientes' })
  }
}

/**
 * POST /api/orders/:id/reenviar-correo
 */
export async function resendOrderEmail(req: Request, res: Response) {
  try {
    const orderId = Number(req.params.id)
    if (!Number.isInteger(orderId) || orderId <= 0) {
      return res.status(400).json({ success: false, error: 'ID de pedido inválido' })
    }

    const sedeId = allowedSedeId(req)
    if (sedeId === null) {
      return res.status(403).json({ success: false, error: NO_SEDE })
    }

    const result = await orderEmailService.resendOrderEmail(orderId, sedeId)

    if (result === 'no-encontrado') return res.status(404).json({ success: false, error: 'Pedido no encontrado' })
    if (result === 'otra-sede') return res.status(403).json({ success: false, error: OTHER_SEDE })
    if (result === 'fallido') {
      return res.status(502).json({ success: false, error: 'No se pudo enviar el correo. Revisa correo_error en el pedido.' })
    }

    return res.status(202).json({ success: true, message: 'Correo en envío' })
  } catch (error) {
    console.error('Error resending order email:', error)
    return res.status(500).json({ success: false, error: 'Error al reenviar el correo' })
  }
}
