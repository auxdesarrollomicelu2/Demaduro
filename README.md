# 🍽️ Demaduro - Sistema de Pedidos a Domicilio

Sistema de pedidos en línea para Demaduro: menú, carrito, checkout y confirmación del pedido por correo a cada sede.

---

## 📁 Estructura del Proyecto

```
Demaduro/
├── api/                   ← BACKEND (Node.js + Express + TypeScript)
│   ├── src/
│   │   ├── server.ts      ← Servidor principal
│   │   ├── config/        ← Base de datos, correo (Azure), Cloudflare R2
│   │   ├── models/        ← Modelos Sequelize
│   │   ├── services/      ← Lógica de negocio
│   │   ├── controllers/   ← Controladores HTTP
│   │   ├── routes/        ← Rutas de la API (documentadas en Swagger)
│   │   ├── middleware/    ← Autenticación y carga de archivos
│   │   └── types/         ← Interfaces TypeScript
│   ├── database/
│   │   └── schema.sql     ← Estructura de la base de datos (esquema "dema")
│   └── package.json
│
├── src/                   ← FRONTEND (React + TypeScript + Vite)
│   ├── components/        ← cart, checkout, home, layout, menu, sede, ui
│   ├── context/           ← Estado del carrito
│   ├── hooks/
│   ├── lib/               ← API, carrito, checkout, menú, WhatsApp, mapas
│   ├── pages/
│   ├── assets/
│   └── main.tsx
│
├── public/                ← Archivos públicos (ej. QR de pago en public/qr/)
├── index.html
├── package.json           ← Dependencias del frontend
├── vite.config.ts
└── tailwind.config.js
```

---

## 🚀 Instalación

### 1. Instalar dependencias

```bash
npm install          # Frontend
cd api && npm install  # Backend
```

### 2. Base de datos

Ejecutar `api/database/schema.sql` en PostgreSQL. Crea el esquema `dema` con sus tablas, relaciones e índices.

En una base que ya existe, ejecutar además los archivos de `api/database/migrations/` **antes de desplegar** la versión que los incluye.

### 3. Variables de entorno

Solo existe **un archivo `.env`**, en `api/.env`. **Nunca se sube al repositorio.**

```env
# Servidor
PORT=3001
NODE_ENV=development
FRONTEND_URL=http://localhost:5173
ALLOWED_ORIGINS=http://localhost:5173

# Base de datos
DB_URL=
DB_SCHEMA=dema

# Autenticación
JWT_SECRET=

# Correo (Azure Communication Services)
AZURE_COMMUNICATION_CONNECTION_STRING=
SENDER_EMAIL=

# Comprobantes de pago (Cloudflare R2)
CLOUDFLARE_ACCOUNT_ID=
CLOUDFLARE_ACCESS_KEY_ID=
CLOUDFLARE_SECRET_ACCESS_KEY=
CLOUDFLARE_BUCKET_NAME=

# Sedes en prueba (ids separados por coma) y copia oculta de sus pedidos
SEDES_PILOTO=
CORREO_COPIA=
```

En las sedes de `SEDES_PILOTO` con llave Bre-B o QR el pago es solo por transferencia, y cada pedido envía copia oculta a `CORREO_COPIA`.

El frontend usa `VITE_API_URL` (URL del backend). En desarrollo no hace falta: por defecto usa `http://localhost:3001`.

---

## 🎯 Ejecutar el Proyecto

**Backend (puerto 3001):**
```bash
cd api
npm run dev
```

**Frontend (puerto 5173):**
```bash
npm run dev
```

---

## 📧 Seguimiento del correo a la sede

El correo llega a la dirección `email_pedidos` de cada sede. Cada pedido guarda el resultado en `correo_estado` (`pendiente`, `enviado`, `fallido`), junto con el destinatario, los intentos y el error.

- `GET /api/orders/correos-pendientes`: correos fallidos, o sin resultado después de 10 minutos.
- `POST /api/orders/{id}/reenviar-correo`: reenvía al correo actual de la sede.

Ambos requieren token. Si el bot de WhatsApp reintenta un pedido cuyo correo falló, se vuelve a enviar.

En todas las consultas y cambios de pedidos con token, un vendedor solo accede a los de su sede. `enviado` significa que Azure completó el envío, no que el correo llegó a la bandeja de entrada.

---

## 🛠️ Stack Tecnológico

**Frontend:** React 19 + TypeScript, Vite, Tailwind CSS, React Router

**Backend:** Node.js + Express + TypeScript, PostgreSQL (Sequelize), Azure Communication Email, Cloudflare R2

---

## 📦 Scripts

**Frontend:**
- `npm run dev` - Desarrollo
- `npm run build` - Build de producción
- `npm run lint` - Linter

**Backend:**
- `npm run dev` - Desarrollo con recarga automática
- `npm run build` - Compilar TypeScript
- `npm start` - Producción

---

## 🌐 URLs (desarrollo)

- Frontend: http://localhost:5173
- Backend API: http://localhost:3001
- Documentación API (Swagger): http://localhost:3001/api-docs
- Health Check: http://localhost:3001/health
