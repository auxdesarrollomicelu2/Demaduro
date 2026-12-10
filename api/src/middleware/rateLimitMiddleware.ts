import rateLimit from 'express-rate-limit'

// Cada cotización puede consumir una consulta a Google
export const deliveryQuoteLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: 'Has intentado muchas veces. Espera unos minutos e inténtalo de nuevo.' },
})
