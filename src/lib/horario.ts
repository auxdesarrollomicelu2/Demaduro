type DaySchedule = { abre: string; cierra: string } | null

const DAY_KEYS = ['dom', 'lun', 'mar', 'mie', 'jue', 'vie', 'sab']
const DAY_NAMES = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado']
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const RULE = /^([a-z]{3})(?:-([a-z]{3}))? (\d{2}:\d{2})-(\d{2}:\d{2})$/

/**
 * Convierte "dom-mie 12:00-21:00, jue 12:00-22:00" en los 7 días de la semana, domingo primero.
 * Los días que no aparecen quedan cerrados. Retorna null si no hay horario o el formato no es válido.
 */
function parseHorario(horario?: string | null) {
  if (!horario?.trim()) return null

  const days: DaySchedule[] = Array(7).fill(null)
  for (const rule of horario.split(',')) {
    const match = rule.trim().toLowerCase().match(RULE)
    if (!match) return null

    const from = DAY_KEYS.indexOf(match[1])
    const to = DAY_KEYS.indexOf(match[2] ?? match[1])
    if (from < 0 || to < 0) return null

    for (let day = from; ; day = (day + 1) % 7) {
      days[day] = { abre: match[3], cierra: match[4] }
      if (day === to) break
    }
  }

  return days
}

function bogotaNow(now: Date) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Bogota',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now)
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? ''

  return { day: WEEKDAYS.indexOf(part('weekday')), time: `${part('hour')}:${part('minute')}` }
}

export function formatHour(time: string) {
  const [hour, minutes] = time.split(':').map(Number)
  const clock = `${hour % 12 || 12}:${String(minutes).padStart(2, '0')}`
  if (hour === 12 && minutes === 0) return `${clock} m.`
  return `${clock} ${hour < 12 ? 'a. m.' : 'p. m.'}`
}

function nextOpening(days: DaySchedule[], day: number, time: string) {
  const today = days[day]
  if (today && time < today.abre) return `hoy a las ${formatHour(today.abre)}`

  for (let offset = 1; offset <= 7; offset++) {
    const next = days[(day + offset) % 7]
    if (!next) continue
    const when = offset === 1 ? 'mañana' : `el ${DAY_NAMES[(day + offset) % 7]}`
    return `${when} a las ${formatHour(next.abre)}`
  }

  return null
}

/**
 * Estado de la sede en hora de Colombia. Sin horario cargado retorna null y no se restringen los pedidos.
 */
export function getSedeStatus(horario?: string | null, now = new Date()) {
  const days = parseHorario(horario)
  if (!days) return null

  const { day, time } = bogotaNow(now)
  const today = days[day]
  const abierta = Boolean(today && time >= today.abre && time < today.cierra)

  return { abierta, proximaApertura: abierta ? null : nextOpening(days, day, time) }
}

/**
 * Agrupa los días consecutivos con el mismo horario: "Domingo a miércoles", "12:00 m. a 9:00 p. m."
 */
export function groupSchedule(horario?: string | null) {
  const days = parseHorario(horario)
  if (!days) return []

  const groups: { from: number; to: number; hours: string }[] = []
  days.forEach((item, day) => {
    const hours = item ? `${formatHour(item.abre)} a ${formatHour(item.cierra)}` : 'Cerrado'
    const last = groups[groups.length - 1]
    if (last?.hours === hours) last.to = day
    else groups.push({ from: day, to: day, hours })
  })

  return groups.map(({ from, to, hours }) => {
    const first = DAY_NAMES[from][0].toUpperCase() + DAY_NAMES[from].slice(1)
    return { days: from === to ? first : `${first} a ${DAY_NAMES[to]}`, hours }
  })
}
