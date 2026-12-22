import crypto from 'node:crypto'
import { QueryTypes } from 'sequelize'
import sequelize from '../config/database.js'
import { Sede } from '../models/index.js'
import { normalizeText } from '../helpers/textHelper.js'

export class DeliveryError extends Error {}

// La dirección escrita no se pudo ubicar con precisión
export class AddressNotFoundError extends DeliveryError {}

// La dirección supera la distancia máxima de domicilio de la sede
export class OutOfCoverageError extends DeliveryError {
  constructor(
    public distanciaKm: number,
    public coberturaKm: number
  ) {
    super('Esa dirección está fuera de nuestra zona de domicilio. Puedes recoger tu pedido en tienda.')
  }
}

export interface DeliveryQuote {
  sede_id: number
  lat: number
  lng: number
  distancia_km: number
  valor: number
  exp: number
}

const ROUTES_URL = 'https://routes.googleapis.com/directions/v2:computeRoutes'
const GEOCODE_URL = 'https://maps.googleapis.com/maps/api/geocode/json'
const ROUTES_TIMEOUT_MS = 8000
const QUOTE_TTL_MS = 15 * 60 * 1000
const CACHE_TTL_MS = 24 * 60 * 60 * 1000
const CACHE_MAX_ENTRIES = 1000
const MAX_KM = 999.9 // límite de orders.distancia_km

const SERVICE_UNAVAILABLE = 'No pudimos calcular tu domicilio en este momento. Inténtalo de nuevo o recoge en tienda.'

// Ubicaciones aceptadas: el punto exacto o interpolado en la cuadra; las aproximadas (barrio, zona) se rechazan
const PRECISE_LOCATION_TYPES = ['ROOFTOP', 'RANGE_INTERPOLATED']

const routeCache = new Map<string, { distanceMeters: number; expiresAt: number }>()
const geocodeCache = new Map<string, { location: { lat: number; lng: number } | null; expiresAt: number }>()

function setCached<T>(cache: Map<string, T & { expiresAt: number }>, key: string, value: T) {
  cache.delete(key)
  if (cache.size >= CACHE_MAX_ENTRIES) cache.delete(cache.keys().next().value as string)
  cache.set(key, { ...value, expiresAt: Date.now() + CACHE_TTL_MS })
}

function getApiKey() {
  const apiKey = process.env.GOOGLE_ROUTES_API_KEY
  if (!apiKey) {
    console.warn('⚠️ GOOGLE_ROUTES_API_KEY no configurada')
    throw new DeliveryError(SERVICE_UNAVAILABLE)
  }
  return apiKey
}

export function isValidColombiaLocation(lat: unknown, lng: unknown): lat is number {
  return typeof lat === 'number' && typeof lng === 'number' && lat >= -4.3 && lat <= 13.5 && lng >= -82 && lng <= -66.8
}

function parseCoordinates(value?: string) {
  const [lat, lng] = (value ?? '').split(',').map((part) => Number(part.trim()))
  return Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null
}

const roundTo = (value: number, decimals: number) => Number(value.toFixed(decimals))

async function requestDistanceMeters(origin: { lat: number; lng: number }, destination: { lat: number; lng: number }) {
  const apiKey = getApiKey()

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
  setCached(routeCache, key, { distanceMeters })

  return distanceMeters
}

interface GeocodeResponse {
  status?: string
  error_message?: string
  results?: { geometry: { location: { lat: number; lng: number }; location_type: string }; partial_match?: boolean }[]
}

/**
 * Coordenadas de una dirección escrita. Guarda también las direcciones que no se ubicaron para no repetir la consulta.
 */
async function geocodeAddress(address: string) {
  const key = normalizeText(address)
  const cached = geocodeCache.get(key)
  if (cached && cached.expiresAt > Date.now()) {
    if (!cached.location) throw new AddressNotFoundError('Dirección no ubicada')
    return cached.location
  }

  const params = new URLSearchParams({ address, components: 'country:CO', region: 'co', language: 'es', key: getApiKey() })

  let json: GeocodeResponse
  try {
    const response = await fetch(`${GEOCODE_URL}?${params}`, { signal: AbortSignal.timeout(ROUTES_TIMEOUT_MS) })
    if (!response.ok) {
      console.error(`Geocoding API respondió ${response.status}`)
      throw new DeliveryError(SERVICE_UNAVAILABLE)
    }
    json = (await response.json()) as GeocodeResponse
  } catch (error) {
    if (error instanceof DeliveryError) throw error
    console.error('Error consultando Geocoding API:', error)
    throw new DeliveryError(SERVICE_UNAVAILABLE)
  }

  if (json.status !== 'OK' && json.status !== 'ZERO_RESULTS') {
    console.error(`Geocoding API respondió ${json.status}: ${json.error_message ?? ''}`)
    throw new DeliveryError(SERVICE_UNAVAILABLE)
  }

  const result = json.results?.[0]
  const location =
    result && PRECISE_LOCATION_TYPES.includes(result.geometry.location_type) && !result.partial_match
      ? { lat: roundTo(result.geometry.location.lat, 6), lng: roundTo(result.geometry.location.lng, 6) }
      : null

  setCached(geocodeCache, key, { location })
  if (!location) throw new AddressNotFoundError('Dirección no ubicada')
  return location
}

/**
 * Distancia en moto desde la sede y valor del domicilio según la tabla de tarifas. Rechaza lo que supere la cobertura de la sede.
 */
async function distanceFee(sede: Sede, destination: { lat: number; lng: number }) {
  const distanceMeters = await getDistanceMeters(sedeOrigin(sede), destination)
  const distanciaKm = Math.min(Math.floor(distanceMeters / 100) / 10, MAX_KM)

  const coberturaKm = sede.cobertura_km == null ? null : Number(sede.cobertura_km)
  if (coberturaKm != null && distanciaKm > coberturaKm) throw new OutOfCoverageError(distanciaKm, coberturaKm)

  return { distanciaKm, valor: await getTarifa(distanciaKm) }
}

function sedeOrigin(sede: Sede) {
  const origin = parseCoordinates(sede.coordenadas)
  if (!origin) {
    console.error(`La sede ${sede.id} no tiene coordenadas válidas`)
    throw new DeliveryError(SERVICE_UNAVAILABLE)
  }
  return origin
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

  const { distanciaKm, valor } = await distanceFee(sede, { lat, lng })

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

/**
 * Domicilio de un pedido por WhatsApp: ubica la dirección que escribió el cliente en la ciudad de la sede
 */
export async function quoteAddressDelivery(sede: Sede, direccion: string, barrio: string) {
  const destination = await geocodeAddress([direccion, barrio, sede.ciudad].filter(Boolean).join(', '))
  const { distanciaKm, valor } = await distanceFee(sede, destination)

  return { distancia_km: distanciaKm, costo_domicilio: valor, ubicacion: `${destination.lat},${destination.lng}` }
}
