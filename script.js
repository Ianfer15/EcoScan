document.addEventListener("DOMContentLoaded", () => {
  const video = document.getElementById("camera-video");
  if (!video) return;

  const startButton = document.getElementById("start-camera");
  const stopButton = document.getElementById("stop-camera");
  const cameraBox = document.getElementById("camera-box");
  const status = document.getElementById("camera-status");
  let stream = null;

  async function startCamera() {
    if (!navigator.mediaDevices?.getUserMedia) {
      alert("La cámara requiere HTTPS o localhost y un navegador compatible.");
      return;
    }
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: "environment" } }
      });
      video.srcObject = stream;
      await video.play();
      cameraBox.classList.add("active");
      status.textContent = "Cámara activa";
      startButton.disabled = true;
      stopButton.disabled = false;

      // INTEGRACIÓN IA: el flujo de video está disponible en la variable `video`.
      // El modelo puede analizar sus fotogramas desde aquí.
    } catch (error) {
      console.error(error);
      let message = "No se pudo activar la cámara.";
      if (error.name === "NotAllowedError") message = "Permiso denegado. Autoriza el uso de la cámara en el navegador.";
      if (error.name === "NotFoundError") message = "No se encontró una cámara en este dispositivo.";
      status.textContent = message;
      alert(message);
    }
  }

  function stopCamera() {
    if (stream) {
      stream.getTracks().forEach(track => track.stop());
      stream = null;
    }
    video.srcObject = null;
    cameraBox.classList.remove("active");
    status.textContent = "Cámara desactivada";
    startButton.disabled = false;
    stopButton.disabled = true;
  }

  startButton.addEventListener("click", startCamera);
  stopButton.addEventListener("click", stopCamera);
  window.addEventListener("pagehide", stopCamera);
});

// El modelo de IA puede llamar esta función cuando tenga una predicción.
function mostrarResultado(datos) {
  const empty = document.getElementById("result-empty");
  const result = document.getElementById("result-data");
  if (!empty || !result || !datos) return;

  document.getElementById("result-category").textContent = datos.categoria || "Residuo";
  document.getElementById("result-object").textContent = datos.objeto || "Objeto identificado";
  document.getElementById("result-material").textContent = datos.material || "No determinado";
  document.getElementById("result-classification").textContent = datos.clasificacion || "No determinada";
  document.getElementById("result-confidence").textContent = datos.confianza || "No disponible";
  document.getElementById("result-advice-text").textContent = datos.recomendacion || "Sin recomendación disponible.";

  empty.hidden = true;
  result.hidden = false;
}
