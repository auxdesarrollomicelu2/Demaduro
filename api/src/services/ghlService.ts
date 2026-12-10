import { normalizeText } from '../helpers/textHelper.js'

const GHL_URL ='https://services.leadconnectorhq.com'
const REQUEST_TIMEOUT_MS = 4000
const FIELDS_CACHE_MS = 10 * 60 * 1000

const TAG_POR_ACEPTAR = 'pedido-por-aceptar'
const TAG_ACEPTADO = 'pedido-aceptado'
const ORIGEN_WHATSAPP = 'WhatsApp'

interface ContactField {
  id: string
  options: string[]
}

let fieldsCache: { expiresAt: number; fields: Promise<Map<string, ContactField>> } | null = null

async function ghlFetch(path: string, method: string, body?: unknown) {
  const res = await fetch(`${GHL_URL}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${process.env.GHL_PRIVATE_TOKEN}`,
      Version: '2021-07-28',
      Accept: 'application/json',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  })
  if (!res.ok) throw new Error(`GHL ${method} ${path.split('?')[0]} respondió ${res.status}: ${await res.text()}`)
  return res.json()
}

async function loadContactFields() {
  const data = (await ghlFetch(`/locations/${process.env.GHL_LOCATION_ID}/customFields?model=contact`, 'GET')) as {
    customFields?: { id: string; fieldKey: string; picklistOptions?: string[] }[]
  }
  const fields = new Map<string, ContactField>()
  for (const field of data.customFields ?? []) {
    fields.set(field.fieldKey, { id: field.id, options: field.picklistOptions ?? [] })
  }
  return fields
}

function getContactFields() {
  if (!fieldsCache || fieldsCache.expiresAt < Date.now()) {
    const fields = loadContactFields()
    fieldsCache = { expiresAt: Date.now() + FIELDS_CACHE_MS, fields }
    fields.catch(() => (fieldsCache = null))
  }
  return fieldsCache.fields
}

/**
 * Opción exacta del desplegable que coincide con el valor, sin importar mayúsculas ni tildes
 */
function matchOption(options: string[], value: string) {
  return options.find((option) => normalizeText(option) === normalizeText(value))
}

const isConfigured = () => Boolean(process.env.GHL_PRIVATE_TOKEN && process.env.GHL_LOCATION_ID)

export interface NewOrderSync {
  sedeNombre: string
  tipoEntrega: 'domicilio' | 'recoger'
  detalle: string
}

/**
 * Llena los campos del pedido en el contacto y pone la etiqueta pedido-por-aceptar. Retorna si se sincronizó.
 */
export async function syncNewOrder(contactId: string, order: NewOrderSync) {
  if (!isConfigured()) {
    console.warn('⚠️ GHL no configurado: falta GHL_PRIVATE_TOKEN o GHL_LOCATION_ID')
    return false
  }

  try {
    const fields = await getContactFields()
    const values: [string, string][] = [
      ['contact.sede', order.sedeNombre.replace(/^demaduro\s+/i, '')],
      ['contact.origen_del_pedido', ORIGEN_WHATSAPP],
      ['contact.tipo_de_entrega', order.tipoEntrega === 'domicilio' ? 'Domicilio' : 'Recoger en tienda'],
    ]

    const customFields: { id: string; field_value: string }[] = []
    for (const [key, value] of values) {
      const field = fields.get(key)
      const option = field && matchOption(field.options, value)
      if (option) customFields.push({ id: field.id, field_value: option })
      else console.warn(`⚠️ GHL: "${value}" no es una opción de ${key}`)
    }

    const detalle = fields.get('contact.detalle_pedido')
    if (detalle) customFields.push({ id: detalle.id, field_value: order.detalle })
    else console.warn('⚠️ GHL: no existe el campo contact.detalle_pedido')

    const contactPath = `/contacts/${encodeURIComponent(contactId)}`
    await ghlFetch(contactPath, 'PUT', { customFields })
    await ghlFetch(`${contactPath}/tags`, 'DELETE', { tags: [TAG_POR_ACEPTAR, TAG_ACEPTADO] })
    await ghlFetch(`${contactPath}/tags`, 'POST', { tags: [TAG_POR_ACEPTAR] })
    return true
  } catch (error) {
    console.error(`❌ Error sincronizando el pedido con GHL (contacto ${contactId}):`, error)
    return false
  }
}

/**
 * Pone la etiqueta pedido-aceptado al confirmar el pedido (1 reintento)
 */
export async function markOrderAccepted(contactId: string) {
  if (!isConfigured()) return

  const path = `/contacts/${encodeURIComponent(contactId)}/tags`
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      await ghlFetch(path, 'POST', { tags: [TAG_ACEPTADO] })
      return
    } catch (error) {
      if (attempt === 2) console.error(`❌ Error poniendo ${TAG_ACEPTADO} en GHL (contacto ${contactId}):`, error)
    }
  }
}
