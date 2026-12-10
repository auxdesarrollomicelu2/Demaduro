import { cn } from '@/lib/utils'
import { getSedeStatus } from '@/lib/horario'

export default function SedeStatusBadge({ horario, className }: { horario?: string | null; className?: string }) {
  const status = getSedeStatus(horario)
  if (!status) return null

  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full bg-white px-2.5 py-1 text-xs font-bold shadow-sm',
        status.abierta ? 'text-secondary' : 'text-red-700',
        className
      )}
    >
      <span className={cn('h-2 w-2 rounded-full', status.abierta ? 'bg-secondary' : 'bg-red-600')} aria-hidden="true" />
      {status.abierta ? 'Abierto' : 'Cerrado'}
    </span>
  )
}
