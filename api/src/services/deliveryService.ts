import crypto from 'node:crypto'
import { QueryTypes } from 'sequelize'
import sequelize from '../config/database.js'
import { Sede } from '../models/index.js'

export class DeliveryError extends Error {}

export interface DeliveryQuote {
  sede_id: number
  lat: number
  lng: number
  distancia_km: number
  valor: number
  exp: number
}

const ROUTES_URL = 'https://routes.googleapis.com/directions/v2:computeRoutes'
const ROUTES_TIMEOUT_MS = 8000
const QUOTE_TTL_MS = 15 * 60 * 1000
const CACHE_TTL_MS = 24 * 60 * 60 * 1000
const CACHE_MAX_ENTRIES = 1000
const MAX_KM = 999.9 // límite de orders.distancia_km

const SERVICE_UNAVAILABLE = 'No pudimos calcular tu domicilio en este momento. Inténtalo de nuevo o recoge en tienda.'

const routeCache = new Map<string, { distanceMeters: number; expiresAt: number }>()

export function isValidColombiaLocation(lat: unknown, lng: unknown): lat is number {
  return typeof lat === 'number' && typeof lng === 'number' && lat >= -4.3 && lat <= 13.5 && lng >= -82 && lng <= -66.8
}

function parseCoordinates(value?: string) {
  const [lat, lng] = (value ?? '').split(',').map((part) => Number(part.trim()))
  return Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null
}

const roundTo = (value: number, decimals: number) => Number(value.toFixed(decimals))

async function requestDistanceMeters(origin: { lat: number; lng: number }, destination: { lat: number; lng: number }) {
  const apiKey = process.env.GOOGLE_ROUTES_API_KEY
  if (!apiKey) {
    console.warn('⚠️ GOOGLE_ROUTES_API_KEY no configurada')
    throw new DeliveryError(SERVICE_UNAVAILABLE)
  }

  const toWaypoint = ({ lat, lng }: { lat: number; lng: number }) => ({
    location: { latLng: { latitude: lat, longitude: lng } },
  })

  let response: globalThis.Response
  try {
    response = await fetch(ROUTES_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Goog-Api-Key': apiKey,
        'X-Goog-FieldMask': 'routes.distanceMeters',
      },
      body: JSON.stringify({
        origin: toWaypoint(origin),
        destination: toWaypoint(destination),
        travelMode: 'TWO_WHEELER',
        routingPreference: 'TRAFFIC_UNAWARE',
        regionCode: 'CO',
      }),
      signal: AbortSignal.timeout(ROUTES_TIMEOUT_MS),
    })
  } catch (error) {
    console.error('Error consultando Routes API:', error)
    throw new DeliveryError(SERVICE_UNAVAILABLE)
  }

  if (!response.ok) {
    console.error(`Routes API respondió ${response.status}`)
    throw new DeliveryError(SERVICE_UNAVAILABLE)
  }

  const json = (await response.json()) as { routes?: { distanceMeters?: number }[] }
  const distanceMeters = json.routes?.[0]?.distanceMeters
  if (typeof distanceMeters !== 'number') {
    throw new DeliveryError('No encontramos una ruta hasta ese punto. Mueve el pin a una calle cercana.')
  }

  return distanceMeters
}

/**
 * Distancia en moto desde la sede. Redondea el punto a ~11 m y reutiliza el resultado para no repetir consultas.
 */
async function getDistanceMeters(origin: { lat: number; lng: number }, destination: { lat: number; lng: number }) {
  const rounded = { lat: roundTo(destination.lat, 4), lng: roundTo(destination.lng, 4) }
  const key = `${origin.lat},${origin.lng}:${rounded.lat},${rounded.lng}`

  const cached = routeCache.get(key)
  if (cached && cached.expiresAt > Date.now()) return cached.distanceMeters

  const distanceMeters = await requestDistanceMeters(origin, rounded)

  routeCache.delete(key)
  if (routeCache.size >= CACHE_MAX_ENTRIES) routeCache.delete(routeCache.keys().next().value as string)
  routeCache.set(key, { distanceMeters, expiresAt: Date.now() + CACHE_TTL_MS })

  return distanceMeters
}

/**
 * Tarifa de la distancia indicada. Por encima de la tabla aplica la última fila y por debajo la primera.
 */
async function getTarifa(km: number) {
  const [row] = await sequelize.query<{ valor: number | null }>(
    `SELECT COALESCE(
       (SELECT valor FROM dema.tarifas_domicilio WHERE distancia_km <= :km ORDER BY distancia_km DESC LIMIT 1),
       (SELECT valor FROM dema.tarifas_domicilio ORDER BY distancia_km LIMIT 1)
     ) AS valor`,
    { replacements: { km }, type: QueryTypes.SELECT }
  )

  if (row?.valor == null) {
    console.error('La tabla tarifas_domicilio está vacía')
    throw new DeliveryError(SERVICE_UNAVAILABLE)
  }

  return Number(row.valor)
}

function quoteSignature(payload: string) {
  const secret = process.env.JWT_SECRET
  if (!secret) {
    console.error('JWT_SECRET no configurado')
    throw new DeliveryError(SERVICE_UNAVAILABLE)
  }

  // Llave derivada: una cotización nunca sirve como token de sesión
  const key = crypto.createHmac('sha256', secret).update('delivery-quote').digest()
  return crypto.createHmac('sha256', key).update(payload).digest('base64url')
}

function signQuote(quote: DeliveryQuote) {
  const payload = Buffer.from(JSON.stringify(quote)).toString('base64url')
  return `${payload}.${quoteSignature(payload)}`
}

export function verifyDeliveryQuote(token: string | undefined, sedeId: number): DeliveryQuote | null {
  const [payload, signature, ...rest] = (token ?? '').split('.')
  if (!payload || !signature || rest.length > 0) return null

  const expected = Buffer.from(quoteSignature(payload))
  const received = Buffer.from(signature)
  if (expected.length !== received.length || !crypto.timingSafeEqual(expected, received)) return null

  const quote = JSON.parse(Buffer.from(payload, 'base64url').toString()) as DeliveryQuote
  return quote.sede_id === sedeId && quote.exp > Date.now() ? quote : null
}

export async function quoteDelivery(sedeId: number, lat: number, lng: number) {
  const sede = await Sede.findByPk(sedeId)
  if (!sede || !sede.activo) throw new DeliveryError('La sede no está recibiendo pedidos')

  const origin = parseCoordinates(sede.coordenadas)
  if (!origin) {
    console.error(`La sede ${sedeId} no tiene coordenadas válidas`)
    throw new DeliveryError(SERVICE_UNAVAILABLE)
  }

  const distanceMeters = await getDistanceMeters(origin, { lat, lng })
  const distanciaKm = Math.min(Math.floor(distanceMeters / 100) / 10, MAX_KM)
  const valor = await getTarifa(distanciaKm)

  const cotizacion = signQuote({
    sede_id: sedeId,
    lat: roundTo(lat, 6),
    lng: roundTo(lng, 6),
    distancia_km: distanciaKm,
    valor,
    exp: Date.now() + QUOTE_TTL_MS,
  })

  return { distancia_km: distanciaKm, costo_domicilio: valor, cotizacion }
}
