// Shinext — entry point público (puerto TS de app.js).
//
// Banners (fallback local + gestionados en Cloudflare D1, best-effort),
// PWA install, registro del service worker y dataLayer para conversiones.
// Los banners gestionados se leen del Worker dispatch (GET /banners,
// fase 2 de la migración fuera de Firebase): si la lectura falla o no
// hay campañas, se sigue con el fallback local sin romper la página.
import { escapeHtml } from "./lib/format";
import type { Banner } from "./lib/types";

document.head.insertAdjacentHTML(
  "beforeend",
  '<link rel="stylesheet" href="/overrides.css">',
);

const installButton = document.querySelector<HTMLButtonElement>("#install-app");
const status = document.querySelector<HTMLElement>("#install-status");
const year = document.querySelector<HTMLElement>("#year");

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: string }>;
}

let deferredPrompt: BeforeInstallPromptEvent | null = null;

if (year) year.textContent = String(new Date().getFullYear());

// Barra fija de acciones en móvil: se oculta al bajar para leer (para que
// ningún texto quede tapado por ella) y reaparece al subir o al llegar al
// final de la página. En escritorio la barra no existe (display:none).
const mobileActions = document.querySelector<HTMLElement>(".mobile-actions");
if (mobileActions) {
  let lastScrollY = window.scrollY;
  let ticking = false;
  const updateMobileActions = (): void => {
    ticking = false;
    const y = window.scrollY;
    const scrollingDown = y > lastScrollY + 4;
    const scrollingUp = y < lastScrollY - 4;
    const nearBottom =
      window.innerHeight + y >= document.body.scrollHeight - 8;
    if (scrollingDown && y > 140 && !nearBottom) {
      mobileActions.classList.add("mobile-actions--hidden");
    } else if (scrollingUp || y <= 140 || nearBottom) {
      mobileActions.classList.remove("mobile-actions--hidden");
    }
    lastScrollY = y;
  };
  window.addEventListener(
    "scroll",
    () => {
      if (!ticking) {
        ticking = true;
        requestAnimationFrame(updateMobileActions);
      }
    },
    { passive: true },
  );
}

window.dataLayer = window.dataLayer || [];

function track(name: string, params: Record<string, unknown> = {}): void {
  window.dataLayer?.push({ event: name, ...params });
}

document.querySelectorAll<HTMLElement>("[data-conversion]").forEach((element) => {
  element.addEventListener("click", () =>
    track(element.dataset.conversion ?? "", {
      page_location: window.location.href,
    }),
  );
});

// Contrato de banners gestionados en Cloudflare (CRM Contenido → D1 →
// GET /banners en dispatch). Este arreglo local es el fallback; se
// reemplaza cuando hay campañas activas gestionadas.
window.ShinextBanners = window.ShinextBanners || [
  {
    id: "blog-guia-01",
    type: "content",
    placement: "blog",
    title: "¿Mantenimiento o limpieza profunda?",
    text: "Conoce cuándo conviene cada opción en nuestra guía de limpieza.",
    cta: "Leer guía",
    href: "/blog/limpieza-profunda-vs-mantenimiento/",
    active: true,
    audience: "client",
    device: "all",
  },
  {
    id: "distribuidores-01",
    type: "distributor",
    placement: "distributor",
    title: "¿Eres distribuidor de productos de limpieza?",
    text: "Buscamos alianzas con proveedores para ofrecer mejores condiciones a nuestra operación.",
    cta: "Contáctanos",
    href: "https://wa.me/522291437041?text=Hola%20Shinext,%20soy%20distribuidor%20de%20productos%20de%20limpieza",
    active: true,
    audience: "both",
    device: "all",
  },
];

/** Chevron-right de línea (Feather), en lugar de una flecha de texto. */
const CHEVRON_RIGHT_SVG =
  '<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="vertical-align:-2px"><polyline points="9 18 15 12 9 6"/></svg>';

function bannerMatches(banner: Banner | undefined, placement: string): boolean {
  if (!banner || banner.active !== true || banner.placement !== placement) {
    return false;
  }
  const mobile = window.matchMedia("(max-width: 760px)").matches;
  return (
    banner.device === "all" ||
    (mobile && banner.device === "mobile") ||
    (!mobile && banner.device === "desktop")
  );
}

function renderBanners(): void {
  document.querySelectorAll<HTMLElement>("[data-banner-placement]").forEach((slot) => {
    const placement = slot.dataset.bannerPlacement ?? "";
    const banner = (window.ShinextBanners ?? []).find((item) =>
      bannerMatches(item, placement),
    );
    if (!banner) return;
    const link = document.createElement("a");
    link.className = `campaign-banner campaign-banner-${banner.type || "standard"}`;
    link.href = banner.href || "#";
    link.dataset.bannerId = banner.id;
    if (/^https:\/\//.test(link.href)) {
      link.target = "_blank";
      link.rel = "noopener noreferrer";
    }
    link.innerHTML = `<div class="campaign-banner-copy"><span class="campaign-banner-kicker">${banner.type === "distributor" ? "Alianzas Shinext" : banner.type === "content" ? "Guía Shinext" : "Promoción"}</span><strong>${escapeHtml(banner.title)}</strong><span>${escapeHtml(banner.text)}</span><b>${escapeHtml(banner.cta || "Conocer más")} ${CHEVRON_RIGHT_SVG}</b></div>`;
    if (banner.image) {
      const image = document.createElement("img");
      image.src = banner.image;
      image.alt = "";
      image.loading = "lazy";
      link.prepend(image);
    }
    slot.replaceChildren(link);
    track("banner_impression", {
      banner_id: banner.id,
      banner_type: banner.type,
      banner_placement: placement,
      page_location: window.location.href,
    });
    link.addEventListener("click", () =>
      track("banner_click", {
        banner_id: banner.id,
        banner_type: banner.type,
        banner_placement: placement,
        page_location: window.location.href,
      }),
    );
  });
}

renderBanners();

// Micro-movimiento de presentación (sin lógica de negocio): sombra del
// header al hacer scroll y reveal sobrio de secciones/tarjetas. Con
// prefers-reduced-motion o sin IntersectionObserver todo queda visible.
const siteHeader = document.querySelector<HTMLElement>(".site-header");
if (siteHeader) {
  const updateHeader = (): void => {
    siteHeader.classList.toggle("is-scrolled", window.scrollY > 8);
  };
  updateHeader();
  window.addEventListener("scroll", updateHeader, { passive: true });
}

const revealTargets = document.querySelectorAll<HTMLElement>(
  ".section-heading,.service-card,.steps article,.quote-band,.work-band," +
    ".trust-strip article,.install-card,.blog-teaser article," +
    ".blog-list article,.campaign-banner",
);
const prefersReducedMotion = window.matchMedia(
  "(prefers-reduced-motion: reduce)",
).matches;
if (!prefersReducedMotion && "IntersectionObserver" in window) {
  const revealObserver = new IntersectionObserver(
    (entries) => {
      entries.forEach((entry) => {
        if (entry.isIntersecting) {
          entry.target.classList.add("is-visible");
          revealObserver.unobserve(entry.target);
        }
      });
    },
    { threshold: 0.12, rootMargin: "0px 0px -40px 0px" },
  );
  revealTargets.forEach((element, index) => {
    element.classList.add("reveal");
    element.style.setProperty("--reveal-delay", `${(index % 3) * 70}ms`);
    revealObserver.observe(element);
  });
}

const DISPATCH_URL = "https://shinext-dispatch.juliiocontreras.workers.dev";

async function loadManagedBanners(): Promise<void> {
  try {
    const response = await fetch(`${DISPATCH_URL}/banners`);
    if (!response.ok) return;
    const payload = (await response.json()) as { banners?: Banner[] };
    const managed = (payload.banners ?? [])
      .filter((banner) => banner.active === true)
      .sort((a, b) => Number(b.priority || 0) - Number(a.priority || 0));

    if (managed.length) {
      window.ShinextBanners = managed;
      renderBanners();
    }
  } catch {
    // Keep the local campaign fallback if managed content is unavailable.
  }
}

void loadManagedBanners();

window.addEventListener("beforeinstallprompt", (event) => {
  const promptEvent = event as BeforeInstallPromptEvent;
  promptEvent.preventDefault();
  deferredPrompt = promptEvent;
  if (installButton) installButton.hidden = false;
  if (status) status.textContent = "Tu navegador ya permite instalar Shinext.";
});

if (installButton) {
  installButton.addEventListener("click", async () => {
    if (!deferredPrompt) return;
    track("pwa_install_prompt");
    await deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;
    track("pwa_install_result", { outcome });
    if (status) {
      status.textContent =
        outcome === "accepted"
          ? "Shinext se está instalando."
          : "Puedes instalarla más tarde desde este mismo apartado.";
    }
    deferredPrompt = null;
    installButton.hidden = true;
  });
}

window.addEventListener("appinstalled", () => {
  track("pwa_installed");
  if (status) status.textContent = "Shinext ya está instalada en este dispositivo.";
});

if ("serviceWorker" in navigator) {
  window.addEventListener("load", () =>
    navigator.serviceWorker.register("/sw.js").catch(() => {}),
  );
}
