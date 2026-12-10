import crypto from 'node:crypto'
import type { NextFunction, Request, Response } from 'express'

/**
 * Solo GoHighLevel puede crear pedidos por WhatsApp: el encabezado x-api-key debe coincidir con PEDIDOS_API_KEY
 */
export function requirePedidosApiKey(req: Request, res: Response, next: NextFunction) {
  const expected = Buffer.from(process.env.PEDIDOS_API_KEY ?? '')
  const received = Buffer.from(req.get('x-api-key') ?? '')

  if (expected.length === 0 || expected.length !== received.length || !crypto.timingSafeEqual(expected, received)) {
    res.status(401).json({ success: false, error: 'NO_AUTORIZADO', mensaje: 'Clave de acceso inválida' })
    return
  }

  next()
}
