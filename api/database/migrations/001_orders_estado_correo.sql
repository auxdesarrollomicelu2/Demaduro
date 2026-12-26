-- Seguimiento del correo que se envía a la sede.
-- Ejecutar ANTES de desplegar esta versión: el backend consulta estas columnas.
-- Los pedidos anteriores quedan con correo_estado NULL (sin información).
ALTER TABLE dema.orders
    ADD COLUMN IF NOT EXISTS correo_estado VARCHAR(20),          -- pendiente, enviado, fallido
    ADD COLUMN IF NOT EXISTS correo_destinatario VARCHAR(100),
    ADD COLUMN IF NOT EXISTS correo_intentos INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS correo_actualizado_at TIMESTAMP,
    ADD COLUMN IF NOT EXISTS correo_error TEXT;
