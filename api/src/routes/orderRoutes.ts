import { Router } from 'express'
import * as orderController from '../controllers/orderController.js'
import { authenticateToken, requireSede } from '../middleware/authMiddleware.js'
import { uploadPaymentProof } from '../middleware/uploadMiddleware.js'
import { deliveryQuoteLimiter } from '../middleware/rateLimitMiddleware.js'
import { requirePedidosApiKey } from '../middleware/apiKeyMiddleware.js'

const router = Router()

/**
 * @swagger
 * /api/orders:
 *   post:
 *     tags: [Orders]
 *     summary: Crear un nuevo pedido (público - no requiere autenticación)
 *     description: Los precios se calculan en el servidor. Genera el código del pedido (ej. LAU-0001) y envía el correo a la sede.
 *     requestBody:
 *       required: true
 *       content:
 *         multipart/form-data:
 *           schema:
 *             type: object
 *             required:
 *               - sede_id
 *               - tipo_entrega
 *               - cliente_nombre
 *               - cliente_telefono
 *               - metodo_pago
 *               - items
 *             properties:
 *               sede_id:
 *                 type: integer
 *                 example: 2
 *               tipo_entrega:
 *                 type: string
 *                 enum: [domicilio, recoger]
 *               cliente_nombre:
 *                 type: string
 *                 example: Juan Pérez
 *               cliente_telefono:
 *                 type: string
 *                 example: '573001234567'
 *               cliente_email:
 *                 type: string
 *                 example: juan@example.com
 *               barrio:
 *                 type: string
 *                 description: Requerido para domicilio
 *               tipo_vivienda:
 *                 type: string
 *                 enum: [Casa, Unidad residencial]
 *                 description: Requerido para domicilio
 *               direccion_entrega:
 *                 type: string
 *                 description: Requerido para domicilio
 *               cotizacion_domicilio:
 *                 type: string
 *                 description: Requerido para domicilio. Se obtiene de /api/orders/cotizar-domicilio
 *               notas:
 *                 type: string
 *               metodo_pago:
 *                 type: string
 *                 enum: [efectivo, transferencia]
 *               items:
 *                 type: string
 *                 description: JSON con los productos
 *                 example: '[{"product_id":4,"cantidad":1,"observaciones":"Bien asado","complementos":[]}]'
 *               comprobante:
 *                 type: string
 *                 format: binary
 *                 description: Imagen o PDF (máx. 5 MB). Requerido para transferencia
 *     responses:
 *       201:
 *         description: Pedido creado exitosamente
 *       400:
 *         description: Datos inválidos
 *       409:
 *         description: Sede o producto no disponible
 */
router.post('/', uploadPaymentProof, orderController.createOrder)

/**
 * @swagger
 * /api/orders:
 *   get:
 *     tags: [Orders]
 *     summary: Obtener todos los pedidos (requiere autenticación)
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: query
 *         name: sede_id
 *         schema:
 *           type: integer
 *       - in: query
 *         name: estado
 *         schema:
 *           type: string
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *     responses:
 *       200:
 *         description: Lista de pedidos
 *       401:
 *         description: No autenticado
 */
router.get('/', authenticateToken, orderController.getOrders)

/**
 * @swagger
 * /api/orders/sede/{sedeId}:
 *   get:
 *     tags: [Orders]
 *     summary: Obtener pedidos de una sede específica (requiere autenticación)
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: sedeId
 *         required: true
 *         schema:
 *           type: integer
 *         example: 1
 *       - in: query
 *         name: estado
 *         schema:
 *           type: string
 *           enum: [pendiente, confirmado, preparando, entregado, cancelado]
 *       - in: query
 *         name: limit
 *         schema:
 *           type: integer
 *           default: 50
 *     responses:
 *       200:
 *         description: Lista de pedidos de la sede
 *       401:
 *         description: No autenticado
 *       403:
 *         description: Sin permisos para ver esta sede
 */
router.get('/sede/:sedeId', authenticateToken, orderController.getOrdersBySede)

/**
 * @swagger
 * /api/orders/cotizar-domicilio:
 *   post:
 *     tags: [Orders]
 *     summary: Calcular el valor del domicilio hasta el punto confirmado por el cliente
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - sede_id
 *               - lat
 *               - lng
 *             properties:
 *               sede_id:
 *                 type: integer
 *               lat:
 *                 type: number
 *               lng:
 *                 type: number
 *     responses:
 *       200:
 *         description: Distancia, valor y cotización firmada para crear el pedido
 *       422:
 *         description: No se pudo calcular el domicilio
 *       429:
 *         description: Demasiados intentos
 */
router.post('/cotizar-domicilio', deliveryQuoteLimiter, orderController.quoteDelivery)

/**
 * @swagger
 * /api/orders/whatsapp/cotizar:
 *   post:
 *     tags: [Orders]
 *     summary: Calcular un pedido del agente de WhatsApp (GoHighLevel) sin guardarlo
 *     description: Requiere el encabezado x-api-key. Los precios salen de la base de datos y el domicilio se calcula por distancia desde la dirección y el barrio.
 *     responses:
 *       200:
 *         description: Con success true, productos, totales y resumen para el cliente. Con success false, error y mensaje (DATOS_INCOMPLETOS, TELEFONO_INVALIDO, SEDE_CERRADA, SEDE_NO_DISPONIBLE, PRODUCTO_NO_ENCONTRADO, PRODUCTO_AMBIGUO, PRODUCTO_NO_DISPONIBLE, DIRECCION_NO_UBICADA o FUERA_DE_COBERTURA)
 *       401:
 *         description: NO_AUTORIZADO
 * /api/orders/whatsapp:
 *   post:
 *     tags: [Orders]
 *     summary: Crear un pedido del agente de WhatsApp (GoHighLevel)
 *     description: Requiere el encabezado x-api-key y contact_id. Envía el correo a la sede y sincroniza el contacto en GHL.
 *     responses:
 *       201:
 *         description: Pedido creado
 *       200:
 *         description: Pedido repetido en los últimos 10 minutos (duplicado true), o success false con error y mensaje (los mismos de cotizar y CORREO_FALLIDO, con el pedido guardado)
 *       401:
 *         description: NO_AUTORIZADO
 *       500:
 *         description: ERROR_INTERNO
 */
router.post('/whatsapp/cotizar', requirePedidosApiKey, orderController.quoteWhatsappOrder)
router.post('/whatsapp', requirePedidosApiKey, orderController.createWhatsappOrder)

/**
 * @swagger
 * /api/orders/confirmacion/{codigo}:
 *   get:
 *     tags: [Orders]
 *     summary: Resumen del pedido para confirmarlo desde el correo
 *     parameters:
 *       - in: path
 *         name: codigo
 *         required: true
 *         schema:
 *           type: string
 *         example: ARA-0001
 *       - in: query
 *         name: token
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Resumen del pedido
 *       404:
 *         description: Enlace no válido
 *   post:
 *     tags: [Orders]
 *     summary: Confirmar el pedido (botón "Confirmar pedido" del correo)
 *     parameters:
 *       - in: path
 *         name: codigo
 *         required: true
 *         schema:
 *           type: string
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - token
 *             properties:
 *               token:
 *                 type: string
 *     responses:
 *       200:
 *         description: Pedido confirmado
 *       404:
 *         description: Enlace no válido
 */
router.get('/confirmacion/:codigo', orderController.getOrderConfirmation)
router.post('/confirmacion/:codigo', orderController.confirmOrder)

/**
 * @swagger
 * /api/orders/correos-pendientes:
 *   get:
 *     tags: [Orders]
 *     summary: Pedidos cuyo correo a la sede falló o lleva más de 10 minutos sin resultado (requiere autenticación)
 *     description: El vendedor solo ve los de su sede.
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Lista de pedidos
 *       401:
 *         description: No autenticado
 *       403:
 *         description: Usuario sin sede asignada
 */
router.get('/correos-pendientes', authenticateToken, orderController.getUnsentEmails)

/**
 * @swagger
 * /api/orders/{id}/reenviar-correo:
 *   post:
 *     tags: [Orders]
 *     summary: Reenviar a la sede el correo de un pedido (requiere autenticación)
 *     description: Usa el email_pedidos actual de la sede. El vendedor solo puede reenviar los de su sede.
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: integer
 *     responses:
 *       202:
 *         description: Azure aceptó el correo; el resultado queda en correo_estado
 *       403:
 *         description: Sin permisos para esta sede
 *       404:
 *         description: Pedido no encontrado
 *       502:
 *         description: No se pudo enviar
 */
router.post('/:id/reenviar-correo', authenticateToken, orderController.resendOrderEmail)

/**
 * @swagger
 * /api/orders/{id}:
 *   get:
 *     tags: [Orders]
 *     summary: Obtener pedido por ID (requiere autenticación)
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *     responses:
 *       200:
 *         description: Pedido encontrado
 *       404:
 *         description: Pedido no encontrado
 *       401:
 *         description: No autenticado
 */
router.get('/:id', authenticateToken, orderController.getOrderById)

/**
 * @swagger
 * /api/orders/{id}/status:
 *   patch:
 *     tags: [Orders]
 *     summary: Actualizar estado del pedido (requiere autenticación)
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: id
 *         required: true
 *         schema:
 *           type: string
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - estado
 *             properties:
 *               estado:
 *                 type: string
 *                 enum: [pendiente, confirmado, preparando, entregado, cancelado]
 *                 example: confirmado
 *     responses:
 *       200:
 *         description: Estado actualizado
 *       401:
 *         description: No autenticado
 *       403:
 *         description: Sin permisos para esta sede
 */
router.patch('/:id/status', authenticateToken, requireSede, orderController.updateOrderStatus)

export default router
