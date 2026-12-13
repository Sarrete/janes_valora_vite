// IMPORTS FIREBASE (desde npm, no CDN)
import { initializeApp } from "firebase/app";
import {
  getFirestore,
  connectFirestoreEmulator,
  collection,
  query,
  where,
  orderBy,
  onSnapshot
} from "firebase/firestore";
import { getAuth, signInAnonymously, onAuthStateChanged } from "firebase/auth";

// 🔐 Sanitización y validación de texto
const INVISIBLES = /[\u200B-\u200F\u202A-\u202E\u2060-\u206F]/g;
const DANGEROUS = /<\s*\/?\s*(script|img|svg|iframe|object|embed|link|style)\b|on\w+\s*=|javascript:|data:/i;

function sanitizeText(input) {
  if (!input) return '';
  return String(input)
    .replace(INVISIBLES, '')
    .replace(/[\r\n]+/g, ' ')
    .trim();
}

function isSafeText(input) {
  return !DANGEROUS.test(input);
}

// CONFIGURACIÓN FIREBASE usando variables de entorno
const firebaseConfig = {
  apiKey: import.meta.env.VITE_FIREBASE_API_KEY,
  authDomain: import.meta.env.VITE_FIREBASE_AUTH_DOMAIN,
  projectId: import.meta.env.VITE_FIREBASE_PROJECT_ID,
  storageBucket: import.meta.env.VITE_FIREBASE_STORAGE_BUCKET,
  messagingSenderId: import.meta.env.VITE_FIREBASE_MESSAGING_SENDER_ID,
  appId: import.meta.env.VITE_FIREBASE_APP_ID
};

// INICIALIZAR APP Y SERVICIOS
const app = initializeApp(firebaseConfig);
const db = getFirestore(app);
const auth = getAuth(app);

// Autenticación anónima inicial
signInAnonymously(auth).catch((error) =>
  console.error("Error en autenticación anónima:", error)
);

let currentUser = null;
onAuthStateChanged(auth, (user) => {
  if (user) {
    currentUser = user;
  }
});

// 🔑 Conectar al emulador SOLO en desarrollo
if (import.meta.env.DEV) {
  connectFirestoreEmulator(db, "localhost", 8080);
  console.log("🔥 Conectado al Firestore Emulator en localhost:8080");
}

// ELEMENTOS DOM
const form = document.getElementById("ratingForm");
const stars = document.querySelectorAll("#ratingStars .star");
const reviewsContainer = document.getElementById("reviews");
const verTodasBtn = document.getElementById("verTodasBtn");

let currentRating = 0;
let isSubmitting = false;

// MENSAJE INICIAL
reviewsContainer.innerHTML = '<p class="loading">Cargando valoraciones...</p>';

// ESTRELLAS INTERACTIVAS
function updateStars(rating) {
  stars.forEach((star, idx) =>
    star.classList.toggle("selected", idx < rating)
  );
}
stars.forEach((star, idx) => {
  const value = idx + 1;
  star.addEventListener("mouseover", () => updateStars(value));
  star.addEventListener("mouseout", () => updateStars(currentRating));
  star.addEventListener("click", () => {
    currentRating = value;
    updateStars(currentRating);
  });
});

// Helper para convertir archivo a base64
const toBase64 = (file) =>
  new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.readAsDataURL(file);
    reader.onload = () => resolve(reader.result);
    reader.onerror = (error) => reject(error);
  });

// 🔒 Cargar ReCaptcha v3 dinámicamente usando variable de entorno
(function loadRecaptcha() {
  const script = document.createElement("script");
  script.src = `https://www.google.com/recaptcha/api.js?render=${import.meta.env.VITE_RECAPTCHA_SITE_KEY}`;
  script.async = true;
  document.head.appendChild(script);

  // Eliminado el console.log en producción
  script.onload = () => {
    // Puedes dejarlo vacío o añadir otra lógica si lo necesitas
  };
})();

// --- Traducciones ---
let t = {};
async function loadTranslations(lang = "es") {
  try {
    const res = await fetch(`/locales/${lang}.json`);
    t = await res.json();
  } catch (err) {
    console.error("Error cargando traducciones, usando español por defecto", err);
    const res = await fetch(`/locales/es.json`);
    t = await res.json();
  }
}

// Selecciona el menú idioma (usa el id correcto del HTML)
const langSelector = document.getElementById("language-selector");

// Inicializar con el idioma actual del <html>
loadTranslations(document.documentElement.lang || "es");

// Escuchar cambios en el menú idioma
if (langSelector) {
  langSelector.addEventListener("change", (e) => {
    const newLang = e.target.value;
    document.documentElement.lang = newLang; // actualiza <html lang="">
    loadTranslations(newLang); // recarga traducciones
  });
}

// --- Feedback popup ---
function mostrarMensaje(key, type = "error") {
  const mensaje =
    (window.translations && window.translations[key]) ||
    t[key] ||
    key;

  const popup = document.createElement("div");
  popup.className = "feedback-popup " + type;
  popup.textContent = mensaje;
  document.body.appendChild(popup);

  setTimeout(() => popup.remove(), 4000);
}

// ENVÍO FORMULARIO
form.addEventListener("submit", async (e) => {
  e.preventDefault();
  if (isSubmitting) return;
  if (!currentUser) {
    mostrarMensaje("error", "error");
    return;
  }

  isSubmitting = true;
  const submitBtn = form.querySelector('button[type="submit"]');
  submitBtn.disabled = true;
  submitBtn.textContent =
  t["reviews.sending"] || "Enviando...";
  
  try {
    const rawName = document.getElementById("name").value;
    const rawComment = document.getElementById("comment").value;
    const name = sanitizeText(rawName);
    const comment = sanitizeText(rawComment);
    const photoFile = document.getElementById("photo").files[0];

    if (!name) throw new Error("nameRequired");
    if (currentRating === 0) throw new Error("ratingRequired");
    if (!isSafeText(name) || !isSafeText(comment)) {
      throw new Error("invalidText");
    }

    // Validación de imagen
    const MAX_BYTES = 5 * 1024 * 1024;
    const ALLOWED = ["image/jpeg", "image/png", "image/webp"];
    let photoURL = null;
    if (photoFile) {
      if (!ALLOWED.includes(photoFile.type)) throw new Error("photoFormat");
      if (photoFile.size > MAX_BYTES) throw new Error("photoSize");

      const base64File = await toBase64(photoFile);
      const res = await fetch("/.netlify/functions/upload-image", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ file: base64File })
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(json.error || "error");
      photoURL = json.secure_url;
    }

    // --- Generar token reCAPTCHA ---
    if (!window.grecaptcha) throw new Error("recaptcha");

    const token = await new Promise((resolve, reject) => {
      grecaptcha.ready(() => {
        grecaptcha.execute(import.meta.env.VITE_RECAPTCHA_SITE_KEY, { action: "submit" })
          .then(resolve)
          .catch(reject);
      });
    });


    // Enviar valoración con token
    const resValoracion = await fetch("/.netlify/functions/save-valoracion", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        uid: currentUser.uid,
        place: "default",
        nombre: name,
        comentario: comment || "Sin comentario",
        rating: currentRating,
        photoURL: photoURL || null,
        recaptchaToken: token
      })
    });

    const dataValoracion = await resValoracion.json().catch(() => ({}));

    if (!resValoracion.ok) {
      console.warn("⚠ save-valoracion falló", dataValoracion);
      throw new Error(dataValoracion.error || "error");
    }

    // Mensaje OK si TODO salió bien
    mostrarMensaje("success", "success");

    // Enviar correo (puede fallar)
    fetch("/.netlify/functions/send-email", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ nombre: name, comentario: comment, rating: currentRating })
    }).catch((err) => console.error("Error enviando email:", err));

    form.reset();
    currentRating = 0;
    updateStars(0);

  } catch (err) {
    console.error("❌ Error general:", err);
    mostrarMensaje(err.message || "error", "error");
  } finally {
    isSubmitting = false;
    submitBtn.disabled = false;
    submitBtn.textContent =
    t["reviews.submit"] || "Enviar valoración";
  }
});

// ESCUCHA EN TIEMPO REAL (solo aprobadas)
const q = query(
  collection(db, "valoraciones"),
  where("aprobado", "==", true),
  orderBy("timestamp", "desc")
);

let todasLasReseñas = [];
let mostrandoTodas = false;

onSnapshot(q, (snapshot) => {
  const nuevas = [];

  snapshot.forEach((doc) => {
    const data = doc.data();

    if (!data?.nombre || typeof data.rating !== "number") return;

    nuevas.push({
      nombre: data.nombre,
      comentario: data.comentario || (t["reviews.noComment"] || "Sin comentario"),
      rating: data.rating,
      photoURL: data.photoURL || null,
      expanded: false
    });
  });

  todasLasReseñas = nuevas;
  renderReviews();
});

// Render de reseñas
function renderReviews() {
  reviewsContainer.innerHTML = "";

  const lista = mostrandoTodas
    ? todasLasReseñas
    : todasLasReseñas.slice(0, 3);

  lista.forEach((r) => {
    const div = document.createElement("div");
    div.classList.add("review-card");

    const h3 = document.createElement("h3");
    h3.textContent = sanitizeText(r.nombre);
    div.appendChild(h3);

    const starsP = document.createElement("p");
    starsP.classList.add("stars-display");
    starsP.textContent =
      "★".repeat(r.rating) + "☆".repeat(5 - r.rating);
    div.appendChild(starsP);

    const p = document.createElement("p");
    p.classList.add("review-text");

    const comentarioSeguro = sanitizeText(
      String(r.comentario)
    );

    const textoCorto =
      comentarioSeguro.length > 120
        ? comentarioSeguro.slice(0, 120) + "..."
        : comentarioSeguro;

    p.textContent = r.expanded
      ? comentarioSeguro
      : textoCorto;

    div.appendChild(p);

    if (comentarioSeguro.length > 120) {
      const btnVerMas = document.createElement("button");

      btnVerMas.classList.add("ver-mas");
      btnVerMas.type = "button";

      btnVerMas.innerText = r.expanded
        ? (t["reviews.viewLess"] || "Ver menos")
        : (t["reviews.viewMore"] || "Ver más");

      btnVerMas.addEventListener("click", () => {
        r.expanded = !r.expanded;
        renderReviews();
      });

      div.appendChild(btnVerMas);
    }

    if (r.photoURL) {
      const img = document.createElement("img");
      img.src = r.photoURL;
      img.alt = t["reviews.photoAlt"] || "Foto valoración";
      img.loading = "lazy";

      div.appendChild(img);
    }

    reviewsContainer.appendChild(div);
  });

  if (verTodasBtn) {
    verTodasBtn.textContent = mostrandoTodas
      ? (t["reviews.viewAllLess"] || "Ver menos valoraciones")
      : (t["reviews.viewAll"] || "Ver todas las valoraciones");
  }
}

// Re-renderizar cuando cambie el idioma
document.addEventListener("translationsLoaded", () => {
  if (window.translations) {
    t = window.translations;
  }

  renderReviews();
});

// Botón global "Ver todas"
if (verTodasBtn) {
  verTodasBtn.addEventListener("click", () => {
    mostrandoTodas = !mostrandoTodas;
    renderReviews();
  });
}
/* ================================
   CONTROL VISIBILIDAD reCAPTCHA v3
================================ */

const valoracionesSection = document.getElementById("valoraciones")

if (valoracionesSection) {
  const observer = new IntersectionObserver(
    (entries) => {
      entries.forEach(entry => {
        if (entry.isIntersecting) {
          document.body.classList.add("grecaptcha-visible")
        } else {
          document.body.classList.remove("grecaptcha-visible")
        }
      })
    },
    { threshold: 0.3 }
  )

  observer.observe(valoracionesSection)
}
