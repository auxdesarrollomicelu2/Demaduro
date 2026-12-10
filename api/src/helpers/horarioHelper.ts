const DAY_KEYS = ['dom', 'lun', 'mar', 'mie', 'jue', 'vie', 'sab']
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const RULE = /^([a-z]{3})(?:-([a-z]{3}))? (\d{2}:\d{2})-(\d{2}:\d{2})$/

/**
 * Indica si la sede está abierta en hora de Colombia, con un horario como
 * "dom-mie 12:00-21:00, jue 12:00-22:00". Sin horario o con formato inválido no se restringen los pedidos.
 */
export function isSedeOpen(horario?: string | null, now = new Date()) {
  if (!horario?.trim()) return true

  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'America/Bogota',
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now)
  const part = (type: string) => parts.find((item) => item.type === type)?.value ?? ''

  const today = WEEKDAYS.indexOf(part('weekday'))
  const time = `${part('hour')}:${part('minute')}`
  let open = false

  for (const rule of horario.split(',')) {
    const match = rule.trim().toLowerCase().match(RULE)
    const from = match ? DAY_KEYS.indexOf(match[1]) : -1
    const to = match ? DAY_KEYS.indexOf(match[2] ?? match[1]) : -1
    if (!match || from < 0 || to < 0) {
      console.error(`Horario de sede inválido: ${horario}`)
      return true
    }

    const inRange = (today - from + 7) % 7 <= (to - from + 7) % 7
    if (inRange && time >= match[3] && time < match[4]) open = true
  }

  return open
}
