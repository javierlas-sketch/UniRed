<div align="center">

# RedUni

**Convierte tus apuntes y exámenes en PDF en bancos de test interactivos con IA.**

Organiza tus asignaturas universitarias, entrena en modo estudio o examen real y sigue tu evolución desde cualquier dispositivo.

![React](https://img.shields.io/badge/React-19-1B326B?style=flat-square&logo=react&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-5-1B326B?style=flat-square&logo=typescript&logoColor=white)
![Tailwind CSS](https://img.shields.io/badge/Tailwind_CSS-4-0F766E?style=flat-square&logo=tailwindcss&logoColor=white)
![Vite](https://img.shields.io/badge/Vite-8-1B326B?style=flat-square&logo=vite&logoColor=white)
![Express](https://img.shields.io/badge/Express-4-0D121C?style=flat-square&logo=express&logoColor=white)
![Firebase](https://img.shields.io/badge/Firebase-Auth_%26_Firestore-0F766E?style=flat-square&logo=firebase&logoColor=white)

</div>

---

## ¿Qué es RedUni?

**RedUni** es una plataforma web multi-asignatura diseñada para estudiantes universitarios y opositores. Permite subir apuntes de teoría y exámenes oficiales en PDF para detectar automáticamente su estructura en bloques y temas, generar preguntas de práctica con IA ancladas a citas reales del temario y simular exámenes con cronómetro, penalizaciones y seguimiento de progreso.

---

## Funcionalidades principales

### Panel de control y seguimiento
- **Diseño Bento Editorial** con **modo claro y modo oscuro** adaptativos y menú lateral desplegable desde el logotipo.
- **Evolución de exámenes:** gráfica de tendencia con nota media y referencia de aprobado sobre 10.
- **Indicadores clave:** total de preguntas, porcentaje de dominio, racha actual/mejor racha y preguntas pendientes de repaso.
- **Progreso por bloques y próxima acción sugerida:** prioriza automáticamente los temas con fallos acumulados o preguntas inéditas para abrir una sesión de estudio en un clic.

### Modo Examen Real y Modo Estudio
- **Modo Examen Real:** corrección diferida, cronómetro configurable, paleta interactiva con banderas de revisión, penalización personalizable y nota sobre 10 con historial.
- **Modo Estudio:** feedback inmediato, explicación con cita teórica del bloque correspondiente, opción de reintentar y marcado de preguntas como **dominadas**.
- **Control total del alcance y formato:** filtra por asignatura completa, bloque, tema o selección personalizada; mezcla de preguntas oficiales y variantes; soporte para **opción única**, **verdadero/falso** y **selección múltiple** (criterio *todo o nada* o *parcial proporcional*).
- **Motor anti-repetición:** prioriza preguntas inéditas y evita duplicar enunciados ya generados.

### Análisis de PDFs e Inteligencia Artificial
- **Extracción local de PDFs** en el navegador con `pdfjs-dist` (hasta **500 páginas** y **20 MB** por archivo).
- **Detección automática de temario:** identifica bloques y temas evitando duplicados exactos o muy similares.
- **Generación de preguntas y exámenes oficiales:** crea preguntas de práctica a partir de los fragmentos de teoría y extrae preguntas de exámenes reales en PDF.
- **Escaneo opcional de figuras y esquemas:** detección selectiva de diagramas relevantes con almacenamiento local de imágenes para mantener la nube ligera.
- **Control de cuota por usuario:** límites configurables por minuto, hora y día con avisos proactivos en pantalla.

### Sincronización, copias y diagnóstico
- **Inicio de sesión con Google** y sincronización en tiempo real en **Cloud Firestore** por usuario.
- **Copia de seguridad en JSON:** exporta e importa todas tus asignaturas, temario, preguntas e historial en un archivo portátil.
- **Reporte de incidencias y diagnóstico:** formulario integrado para que los usuarios comuniquen errores y panel privado de capacidad y diagnóstico para el administrador.

---

## Stack tecnológico

| Capa | Tecnología | Uso |
| :--- | :--- | :--- |
| **Frontend** | React 19 + TypeScript + Vite 8 | Interfaz SPA reactiva y modular |
| **Estilos** | Tailwind CSS 4 + Lucide Icons | Sistema visual Bento Editorial (claro/oscuro) |
| **Procesamiento PDF** | `pdfjs-dist` | Lectura y fragmentación de apuntes en cliente |
| **Backend / Proxy IA** | Express + `tsx` | Rutas `/api/*`, autenticación de tokens y control de cuota |
| **IA Generativa** | `@google/genai` | Análisis de estructura y generación de preguntas |
| **Persistencia y Auth** | Firebase Auth + Cloud Firestore | Cuentas de Google y sincronización multi-dispositivo |

---

## Estructura del proyecto

```text
.
├── index.html                  # Entrada HTML, fuentes tipográficas y metadatos SEO
├── server.ts                   # Servidor Express, proxy seguro de IA, cuotas y diagnóstico
├── package.json                # Dependencias y scripts de desarrollo/producción
├── .env.example                # Plantilla de variables de entorno
└── src/
    ├── App.tsx                 # Estado global, sincronización Firestore y copia JSON
    ├── firebase.ts             # Inicialización de Firebase Auth y Firestore
    ├── types.ts                # Tipos de asignaturas, bloques, temas, preguntas y sesiones
    ├── index.css               # Variables de tema claro/oscuro y estilos base
    ├── lib/                    # Motores de quiz, PDF, cliente API, figuras y utilidades
    └── components/
        ├── AppShell.tsx        # Cabecera y menú lateral desplegable desde el logo
        ├── LoginScreen.tsx     # Pantalla de acceso con Google
        ├── QuizConfigView.tsx  # Panel Bento, evolución y configuración de test
        ├── ActiveSessionView.tsx # Ejecución de examen y estudio con paleta y cronómetro
        ├── ResultsView.tsx     # Corrección detallada, nota y repaso de fallos
        ├── SubjectsFilesTab.tsx      # Subida de PDFs y generación de preguntas con IA
        ├── SubjectsStructureTab.tsx  # Gestión de bloques y temas
        ├── SubjectsBankTab.tsx       # Banco de preguntas con filtros y edición
        ├── SubjectsCoverageTab.tsx   # Cobertura del temario por bloque
        ├── AccountSettingsView.tsx   # Ajustes, copias JSON, reporte de errores y monitor
        └── UniRedLogo.tsx            # Logotipo vectorial y marca RedUni
```

---

## Puesta en marcha en local

### Requisitos previos
- **Node.js 20+** y **npm**
- Clave de API de **Google Gemini** (`GEMINI_API_KEY`)
- Proyecto de **Firebase** con Google Sign-In y Cloud Firestore habilitados

### 1. Instalar dependencias

```bash
npm install
```

### 2. Configurar variables de entorno

Copia `.env.example` a `.env` y completa tus valores:

```bash
cp .env.example .env
```

| Variable | Obligatoria | Descripción |
| :--- | :---: | :--- |
| `GEMINI_API_KEY` | Sí | Clave de API de Gemini (se usa únicamente en el servidor) |
| `APP_URL` | No | URL pública de la aplicación en producción |
| `AI_HOUR_LIMIT` | No | Límite de peticiones de IA por usuario y hora (por defecto: `200`) |
| `AI_DAILY_LIMIT` | No | Límite de peticiones de IA por usuario y día UTC (por defecto: `500`) |
| `OWNER_EMAIL` | No | Correo del administrador con acceso al panel de capacidad y errores |

### 3. Ejecutar en desarrollo

```bash
npm run dev
```

La aplicación quedará disponible en `http://localhost:3000`.

### Scripts disponibles

| Comando | Acción |
| :--- | :--- |
| `npm run dev` | Inicia el servidor Express con Vite en modo desarrollo (puerto `3000`) |
| `npm run build` | Compila el frontend para producción en `dist/` |
| `npm run start` | Inicia el servidor en producción |
| `npm run lint` | Comprueba el tipado completo con TypeScript (`tsc --noEmit`) |

---

## Seguridad y privacidad

- **Clave de IA protegida en servidor:** todas las llamadas al modelo pasan por `/api/*` en `server.ts`; el navegador nunca recibe `GEMINI_API_KEY`.
- **Autenticación verificada:** los endpoints de IA y diagnóstico validan el token de Firebase en cada petición.
- **Registros saneados:** el monitor de errores elimina correos electrónicos, tokens y cadenas sensibles antes de almacenar cualquier diagnóstico en memoria.

---

<div align="center">
  Hecho para estudiar mejor, repasar con criterio y llegar al examen con seguridad.
</div>
