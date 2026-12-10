/* detector.js — Detección de residuos en el navegador con ONNX Runtime Web.

   Todo ocurre en el dispositivo del usuario: el video no se envía a ningún servidor.

   Archivos que necesita (junto a identificar.html):
     modelo/best.onnx       modelo exportado desde Colab (format="onnx")
     modelo/clases.json     nombres de las clases, EN EL MISMO ORDEN que data_v1.yaml
     modelo/destinos.json   clase -> rótulo del contenedor y textos para mostrar

   Qué hace en cada fotograma:
     1. Copia el video a un canvas de 640x640 (con bordes grises para no deformar).
     2. Pasa la imagen al modelo.
     3. Convierte la salida del modelo en cajas, descarta las repetidas (NMS).
     4. Dibuja las cajas sobre el video y llama a mostrarResultado() de script.js.

   Asume un modelo YOLO11 de detección: salida con forma [1, 4 + nº de clases, 8400].
*/
(() => {
  "use strict";

  // ---------- Configuración (lo único que normalmente se toca) ----------
  const RUTA_MODELO = "modelo/best2.onnx";
  const RUTA_CLASES = "modelo/clases.json";
  const RUTA_DESTINOS = "modelo/destinos.json";
  const TAMANO_ENTRADA = 640;      // debe coincidir con imgsz al exportar el modelo
  const UMBRAL_CONFIANZA = 0.4;    // solo se muestran detecciones con al menos 40 % de seguridad
  const UMBRAL_IOU = 0.45;         // cajas que se solapan más que esto se consideran repetidas
  const FOTOGRAMAS_ESTABLES = 3;   // la clase debe repetirse N fotogramas seguidos para mostrar el resultado
  const COLOR_CAJA = "#2ecc71";
  const RUTA_WASM = "https://cdn.jsdelivr.net/npm/onnxruntime-web@1.20.1/dist/";

  // ---------- Funciones de cálculo (no tocan la página; se pueden probar solas) ----------

  // Qué tanto se solapan dos cajas: 0 = nada, 1 = idénticas.
  function iou(a, b) {
    const ix = Math.max(0, Math.min(a.x2, b.x2) - Math.max(a.x1, b.x1));
    const iy = Math.max(0, Math.min(a.y2, b.y2) - Math.max(a.y1, b.y1));
    const inter = ix * iy;
    const union = (a.x2 - a.x1) * (a.y2 - a.y1) + (b.x2 - b.x1) * (b.y2 - b.y1) - inter;
    return union > 0 ? inter / union : 0;
  }

  // Non-Maximum Suppression: de varias cajas sobre el mismo objeto, deja la más segura.
  function nms(cajas, umbralIou) {
    const orden = [...cajas].sort((a, b) => b.score - a.score);
    const elegidas = [];
    for (const c of orden) {
      const repetida = elegidas.some((e) => e.clase === c.clase && iou(e, c) > umbralIou);
      if (!repetida) elegidas.push(c);
    }
    return elegidas;
  }

  // La salida del modelo es una tabla [4 + clases, anclas] guardada en una sola lista:
  // primero las 4 filas de la caja (cx, cy, ancho, alto) y luego una fila por clase.
  function decodificar(datos, numClases, numAnclas, umbral) {
    const cajas = [];
    for (let i = 0; i < numAnclas; i++) {
      let mejor = 0;
      let claseMejor = -1;
      for (let c = 0; c < numClases; c++) {
        const s = datos[(4 + c) * numAnclas + i];
        if (s > mejor) { mejor = s; claseMejor = c; }
      }
      if (claseMejor < 0 || mejor < umbral) continue;
      const cx = datos[i];
      const cy = datos[numAnclas + i];
      const w = datos[2 * numAnclas + i];
      const h = datos[3 * numAnclas + i];
      cajas.push({ x1: cx - w / 2, y1: cy - h / 2, x2: cx + w / 2, y2: cy + h / 2, score: mejor, clase: claseMejor });
    }
    return cajas;
  }

  // Cómo se colocó el video dentro del cuadrado de 640x640 (escala y bordes grises).
  function parametrosLetterbox(vw, vh, tam) {
    const r = Math.min(tam / vw, tam / vh);
    const ancho = Math.round(vw * r);
    const alto = Math.round(vh * r);
    return { r, ancho, alto, dx: Math.floor((tam - ancho) / 2), dy: Math.floor((tam - alto) / 2) };
  }

  // Deshace el letterbox: pasa una caja de coordenadas 640x640 a coordenadas del video original.
  function aCoordenadasVideo(c, lb, vw, vh) {
    const limitar = (v, max) => Math.max(0, Math.min(max, v));
    return {
      x1: limitar((c.x1 - lb.dx) / lb.r, vw),
      y1: limitar((c.y1 - lb.dy) / lb.r, vh),
      x2: limitar((c.x2 - lb.dx) / lb.r, vw),
      y2: limitar((c.y2 - lb.dy) / lb.r, vh),
      score: c.score,
      clase: c.clase,
    };
  }

  // Cómo muestra el navegador el video dentro de su elemento (según CSS object-fit).
  function ajusteVideo(vw, vh, anchoElem, altoElem, fit) {
    if (fit === "contain" || fit === "scale-down") {
      const s = Math.min(anchoElem / vw, altoElem / vh);
      return { sx: s, sy: s, ox: (anchoElem - vw * s) / 2, oy: (altoElem - vh * s) / 2 };
    }
    if (fit === "cover") {
      const s = Math.max(anchoElem / vw, altoElem / vh);
      return { sx: s, sy: s, ox: (anchoElem - vw * s) / 2, oy: (altoElem - vh * s) / 2 };
    }
    return { sx: anchoElem / vw, sy: altoElem / vh, ox: 0, oy: 0 }; // "fill" (el valor por defecto)
  }

  // Para poder probar las funciones de arriba con Node, fuera del navegador.
  if (typeof module !== "undefined" && module.exports) {
    module.exports = { iou, nms, decodificar, parametrosLetterbox, aCoordenadasVideo, ajusteVideo };
  }
  if (typeof document === "undefined") return;

  // ---------- Parte que usa la página (solo en el navegador) ----------
  const estado = {
    sesion: null,
    clases: [],
    destinos: {},
    promesaModelo: null,
    video: null,
    canvas: null,
    ejecutando: false,
    ultimaClase: -1,
    repeticiones: 0,
    avisoClases: false,
  };

  // Canvas oculto de 640x640 donde se prepara la imagen para el modelo.
  const canvasEntrada = document.createElement("canvas");
  canvasEntrada.width = canvasEntrada.height = TAMANO_ENTRADA;
  const ctxEntrada = canvasEntrada.getContext("2d", { willReadFrequently: true });
  const buffer = new Float32Array(3 * TAMANO_ENTRADA * TAMANO_ENTRADA);

  function mostrarEstado(texto) {
    const el = document.getElementById("camera-status");
    if (el) el.textContent = texto;
  }

  // Carga el modelo una sola vez; si ya se está cargando, reutiliza la misma espera.
  function cargarModelo() {
    if (!estado.promesaModelo) {
      estado.promesaModelo = (async () => {
        if (typeof ort === "undefined") throw new Error("onnxruntime-web no se cargó (¿sin internet?)");
        ort.env.wasm.numThreads = 1;
        ort.env.wasm.wasmPaths = RUTA_WASM;
        const [rc, rd] = await Promise.all([fetch(RUTA_CLASES), fetch(RUTA_DESTINOS)]);
        if (!rc.ok || !rd.ok) throw new Error("No se encontraron clases.json o destinos.json");
        estado.clases = await rc.json();
        estado.destinos = await rd.json();
        estado.sesion = await ort.InferenceSession.create(RUTA_MODELO, { executionProviders: ["wasm"] });
      })();
      estado.promesaModelo.catch(() => { estado.promesaModelo = null; });
    }
    return estado.promesaModelo;
  }

  // Crea (una vez) el canvas transparente donde se dibujan las cajas, encima del video.
  function asegurarCanvas() {
    if (estado.canvas) return;
    const caja = document.getElementById("camera-box");
    const canvas = document.createElement("canvas");
    canvas.id = "detector-canvas";
    Object.assign(canvas.style, {
      position: "absolute", inset: "0", width: "100%", height: "100%",
      pointerEvents: "none", zIndex: "2",
    });
    if (getComputedStyle(caja).position === "static") caja.style.position = "relative";
    caja.appendChild(canvas);
    estado.canvas = canvas;
  }

  function limpiarCanvas() {
    if (!estado.canvas) return;
    estado.canvas.getContext("2d").clearRect(0, 0, estado.canvas.width, estado.canvas.height);
  }

  // Copia el fotograma actual al canvas de 640x640 y lo convierte a los números que espera el modelo.
  function prepararEntrada(video) {
    const T = TAMANO_ENTRADA;
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    const lb = parametrosLetterbox(vw, vh, T);
    ctxEntrada.fillStyle = "rgb(114,114,114)";
    ctxEntrada.fillRect(0, 0, T, T);
    ctxEntrada.drawImage(video, 0, 0, vw, vh, lb.dx, lb.dy, lb.ancho, lb.alto);
    const { data } = ctxEntrada.getImageData(0, 0, T, T);
    const plano = T * T;
    for (let i = 0; i < plano; i++) {          // de RGBA entrelazado a tres planos R, G, B entre 0 y 1
      buffer[i] = data[i * 4] / 255;
      buffer[plano + i] = data[i * 4 + 1] / 255;
      buffer[2 * plano + i] = data[i * 4 + 2] / 255;
    }
    return { tensor: new ort.Tensor("float32", buffer, [1, 3, T, T]), lb, vw, vh };
  }

  function dibujar(cajas, vw, vh) {
    const canvas = estado.canvas;
    const video = estado.video;
    const rc = canvas.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const w = Math.round(rc.width * dpr);
    const h = Math.round(rc.height * dpr);
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    const g = canvas.getContext("2d");
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, rc.width, rc.height);

    const rv = video.getBoundingClientRect();
    const estilo = getComputedStyle(video);
    const aj = ajusteVideo(vw, vh, rv.width, rv.height, estilo.objectFit);
    const espejo = estilo.transform.startsWith("matrix(") && parseFloat(estilo.transform.slice(7)) < 0;
    const offX = rv.left - rc.left;
    const offY = rv.top - rc.top;

    g.lineWidth = 3;
    g.font = "600 14px system-ui, sans-serif";
    g.textBaseline = "top";
    for (const c of cajas) {
      let lx1 = c.x1 * aj.sx + aj.ox;
      let lx2 = c.x2 * aj.sx + aj.ox;
      if (espejo) { [lx1, lx2] = [rv.width - lx2, rv.width - lx1]; }
      const x = lx1 + offX;
      const y = c.y1 * aj.sy + aj.oy + offY;
      const ancho = lx2 - lx1;
      const alto = (c.y2 - c.y1) * aj.sy;

      g.strokeStyle = COLOR_CAJA;
      g.strokeRect(x, y, ancho, alto);

      const nombre = estado.clases[c.clase] || "clase " + c.clase;
      const rotulo = (estado.destinos[nombre] && estado.destinos[nombre].rotulo) || nombre;
      const texto = `${rotulo} ${Math.round(c.score * 100)} %`;
      const anchoTexto = g.measureText(texto).width + 10;
      const yEtiqueta = y >= 22 ? y - 22 : y;
      g.fillStyle = COLOR_CAJA;
      g.fillRect(x, yEtiqueta, anchoTexto, 22);
      g.fillStyle = "#000";
      g.fillText(texto, x + 5, yEtiqueta + 4);
    }
  }

  // Muestra el resultado en el panel de la página cuando la misma clase se repite varios fotogramas.
  function actualizarResultado(cajas) {
    if (!cajas.length) { estado.ultimaClase = -1; estado.repeticiones = 0; return; }
    const top = cajas.reduce((a, b) => (b.score > a.score ? b : a));
    if (top.clase === estado.ultimaClase) estado.repeticiones++;
    else { estado.ultimaClase = top.clase; estado.repeticiones = 1; }
    if (estado.repeticiones < FOTOGRAMAS_ESTABLES || typeof mostrarResultado !== "function") return;

    const nombre = estado.clases[top.clase] || "desconocido";
    const info = estado.destinos[nombre] || {};
    mostrarResultado({
      categoria: info.rotulo || nombre,
      objeto: info.nombre || nombre,
      material: info.material || "No determinado",
      clasificacion: info.rotulo ? "Contenedor: " + info.rotulo : "No determinada",
      confianza: Math.round(top.score * 100) + " %",
      recomendacion: info.nota || "Sin recomendación disponible.",
    });
  }

  async function ciclo() {
    if (!estado.ejecutando) return;
    const video = estado.video;
    try {
      if (video.readyState >= 2 && video.videoWidth > 0) {
        const { tensor, lb, vw, vh } = prepararEntrada(video);
        const salida = await estado.sesion.run({ [estado.sesion.inputNames[0]]: tensor });
        if (!estado.ejecutando) return;
        const t = salida[estado.sesion.outputNames[0]];
        const numClases = t.dims[1] - 4;
        const numAnclas = t.dims[2];
        if (numClases !== estado.clases.length && !estado.avisoClases) {
          estado.avisoClases = true;
          console.warn(`El modelo tiene ${numClases} clases pero clases.json tiene ${estado.clases.length}. Revisa que coincidan y que el modelo sea YOLO11.`);
        }
        const cajas = nms(decodificar(t.data, numClases, numAnclas, UMBRAL_CONFIANZA), UMBRAL_IOU)
          .map((c) => aCoordenadasVideo(c, lb, vw, vh));
        dibujar(cajas, vw, vh);
        actualizarResultado(cajas);
      }
    } catch (error) {
      console.error(error);
      estado.ejecutando = false;
      mostrarEstado("Error al ejecutar el modelo. Revisa la consola.");
      return;
    }
    requestAnimationFrame(ciclo);
  }

  // script.js llama a esto cuando la cámara ya está activa.
  async function iniciar(video) {
    estado.video = video;
    asegurarCanvas();
    mostrarEstado("Cargando el modelo…");
    try {
      await cargarModelo();
    } catch (error) {
      console.error(error);
      mostrarEstado("No se pudo cargar el modelo. Revisa la consola.");
      return;
    }
    if (!video.srcObject) return; // la cámara se detuvo mientras cargaba el modelo
    estado.ejecutando = true;
    estado.ultimaClase = -1;
    estado.repeticiones = 0;
    mostrarEstado("Cámara activa · identificando");
    ciclo();
  }

  // script.js llama a esto cuando se detiene la cámara.
  function detener() {
    estado.ejecutando = false;
    limpiarCanvas();
  }

  window.EcoDetector = { iniciar, detener };

  // Empieza a descargar el modelo al abrir la página, para que la cámara arranque más rápido.
  document.addEventListener("DOMContentLoaded", () => {
    if (document.getElementById("camera-video")) cargarModelo().catch(() => {});
  });
})();
