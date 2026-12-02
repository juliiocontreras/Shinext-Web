// Shinext — tipos del marketplace de proveedores de limpieza.
// Shinext NO es una sola empresa de limpieza: es el marketplace que empareja
// clientes de Saltillo con prestadores verificados (independientes o
// Shinext Partners). El cotizador/dispatch calcula el precio del servicio y
// la ganancia del prestador; el portal es del prestador, no de un empleado.

export type ServiceType = "home" | "airbnb" | "office" | "commerce" | "industrial";
export type CleaningLevel = "maintenance" | "deep" | "move";
export type SpaceSize = "small" | "medium" | "large" | "xl";
export type Frequency = "once" | "weekly" | "biweekly" | "monthly";
export type SuppliesSource = "provider" | "shinext";
export type TimeWindow = "morning" | "afternoon" | "evening";
export type ServiceMode = "independent" | "shinext_partner";
export type LeadStatus =
  | "pending"
  | "assigned"
  | "confirmed"
  | "in_progress"
  | "completed"
  | "cancelled";
export type OfferStatus = "pending" | "accepted" | "rejected" | "covered" | "cancelled";
export type OfferDecision = "accept" | "reject";
export type OfferBackend = "firebase" | "cloudflare";
export type RecurrenceStatus = "none" | "active" | "paused";
export type PaymentStatus = "not_started" | "pending" | "paid";

export const SERVICE_TYPES: readonly ServiceType[] = [
  "home",
  "airbnb",
  "office",
  "commerce",
  "industrial",
];

export const SERVICE_LABELS: Record<ServiceType, string> = {
  home: "Casa y hogar",
  airbnb: "Airbnb",
  office: "Oficina",
  commerce: "Comercio",
  industrial: "Industrial",
};

export const TIME_LABELS: Record<TimeWindow, string> = {
  morning: "Mañana · 8:00–12:00",
  afternoon: "Tarde · 12:00–17:00",
  evening: "Tarde-noche · 17:00–20:00",
};

export function isServiceType(value: string): value is ServiceType {
  return (SERVICE_TYPES as readonly string[]).includes(value);
}

/** Entrada del cotizador: lo que el cliente pide, antes de emparejar. */
export interface PricingInput {
  serviceType: ServiceType;
  cleaningLevel: CleaningLevel;
  spaceSize: SpaceSize;
  frequency: Frequency;
  suppliesSource: SuppliesSource;
}

/** Cotización: precio al cliente + reparto marketplace/prestador. */
export interface Quote {
  clientPrice: number;
  commissionRate: number;
  shinextCommission: number;
  workerEarning: number;
  pricingVersion: string;
  currency?: string;
}

/** Solicitud que el cliente envía al dispatch (Worker Cloudflare + D1). */
export interface LeadPayload {
  serviceType: ServiceType;
  cleaningLevel: CleaningLevel;
  zone: string;
  requestedDate: string;
  timeWindow: TimeWindow | string;
  spaceSize: SpaceSize;
  frequency: Frequency;
  suppliesSource: SuppliesSource;
  details: string;
  clientName: string;
  clientPhone: string;
  clientEmail: string;
  quoteAccepted: boolean;
  quotedClientPrice: number;
  pricingVersion: string;
  /** Ubicación opcional del servicio (para distancia real); null si no se comparte. */
  lat?: number | null;
  lon?: number | null;
  /** Prestador elegido desde /proveedores/ (preferencia, no garantía). */
  preferredProviderUid?: string;
}

export interface LeadResult {
  ok?: boolean;
  id?: string;
  folio?: string;
  trackingToken?: string;
  matched?: number;
  clientPrice?: number;
  recurrenceStatus?: RecurrenceStatus;
  error?: string;
}

/** Solicitud seguida por el cliente (respuesta de /track/:token). */
export interface TrackedLead {
  id?: string;
  status: LeadStatus | string;
  statusLabel?: string;
  service_type: ServiceType | string;
  zone?: string;
  requested_date?: string;
  time_window?: string;
  client_price?: number;
  frequency?: Frequency | string;
  recurrence_status?: RecurrenceStatus | string;
  recurrence_confirmation_status?: string;
  next_suggested_date?: string | null;
  client_confirmation_status?: string;
  provider_uid?: string | null;
  provider_name?: string;
  provider_rating?: number;
  provider_completed_services?: number;
  /** Decisión del cliente sobre el prestador asignado: pending/accepted/declined. */
  client_provider_decision?: string;
  declined_count?: number;
  rating_submitted?: boolean;
  error?: string;
}

/** Prestador público (respuesta de GET /providers): sin teléfono ni correo. */
export interface PublicProvider {
  id: string;
  displayName: string;
  zone: string;
  serviceMode: ServiceMode;
  serviceTypes: string[];
  rating: number;
  completedServices: number;
  /** Distancia en km desde la ubicación del cliente, si ambas se conocen. */
  distanceKm: number | null;
  hasLocation: boolean;
}

export interface ProvidersResponse {
  providers: PublicProvider[];
  total: number;
  error?: string;
}

/** Perfil público/operativo de un prestador del marketplace. */
export interface ProviderProfile {
  uid: string;
  displayName?: string;
  fullName?: string;
  zone?: string;
  serviceMode?: ServiceMode;
  serviceTypes?: string[];
  rating?: number;
  completed_services?: number;
  completedServices?: number;
  active?: boolean;
}

export interface ProviderSummary {
  rating?: number;
  completed_services?: number;
  lat?: number | null;
  lon?: number | null;
  hasLocation?: boolean;
  error?: string;
}

/** Oferta de servicio enviada a un prestador (para aceptar/rechazar). */
export interface ProviderOffer {
  id: string;
  status: OfferStatus | string;
  backend: OfferBackend;
  service_type?: string;
  zone?: string;
  requested_date?: string;
  supplies_source?: SuppliesSource | string;
  worker_earning?: number;
  client_price?: number;
  createdAt?: unknown;
  workerView?: {
    serviceType?: string;
    zone?: string;
    scheduledAt?: unknown;
    durationMinutes?: number;
    materialsProvider?: string;
    workerEarning?: number;
    clientPrice?: number;
  };
}

export interface WorkerProfile {
  uid?: string;
  fullName?: string;
  zone?: string;
  serviceMode?: ServiceMode;
  serviceTypes?: string[];
  active?: boolean;
  rating?: number;
  completedServices?: number;
  lat?: number | null;
  lon?: number | null;
}

export interface ServiceRecord {
  id: string;
  status: string;
  serviceType?: string;
  zone?: string;
  scheduledAt?: unknown;
  completedAt?: unknown;
  fullAddress?: string;
  clientContactName?: string;
  clientContactPhone?: string;
  instructions?: string;
  workerEarning?: number;
}

export interface EarningRecord {
  id: string;
  serviceId?: string;
  amount?: number;
  paymentStatus?: string;
  generatedAt?: unknown;
}

export interface SupplyRequest {
  id: string;
  category?: string;
  item?: string;
  quantity?: number;
  status?: string;
  createdAt?: unknown;
}

export interface SupplyChecklist {
  id: string;
  title?: string;
  serviceType?: string;
  items?: string[];
  active?: boolean;
}

export interface AvailabilitySlot {
  weekday: number;
  timeWindow: string;
  available: boolean;
}

/** Banner gestionado (Firestore bannerCampaigns) o fallback local. */
export interface Banner {
  id: string;
  type?: string;
  placement?: string;
  title?: string;
  text?: string;
  cta?: string;
  href?: string;
  image?: string;
  active?: boolean;
  audience?: string;
  device?: "all" | "mobile" | "desktop";
  priority?: number;
  startAt?: { toDate?: () => Date } | null;
  endAt?: { toDate?: () => Date } | null;
}

export interface MediaEmbed {
  id: string;
  articleSlug?: string;
  provider?: "youtube" | "tiktok" | string;
  embedUrl?: string;
  title?: string;
  description?: string;
  thumbnailUrl?: string;
  canonicalUrl?: string;
  publishedAt?: { toDate?: () => Date } | string | Date | null;
  priority?: number;
  active?: boolean;
  public?: boolean;
}

/** Solicitud para registrarse como prestador (trabaja/). */
export interface WorkerApplication {
  ownerUid: string;
  fullName: string;
  email: string;
  phone: string;
  zone: string;
  experience: string;
  availability: string;
  serviceMode: ServiceMode;
  hasOwnSupplies: boolean;
  status: string;
  documentsPending: boolean;
  /** Ubicación opcional del prestador (para distancia real); null si no se comparte. */
  lat?: number | null;
  lon?: number | null;
}

export interface WorkerDocumentRef {
  path: string;
  name: string;
  contentType: string;
  size: number;
}

export type CrmRole =
  | "director"
  | "recruitment"
  | "operations"
  | "accounting"
  | "purchasing"
  | "sales"
  | "worker";

/** Valor de fecha que puede venir de Firestore, de D1 o de un input. */
export type DateLike = { toDate: () => Date } | string | Date | number | null | undefined;

/** Error de API (Worker Cloudflare o Firebase) con mensaje legible. */
export interface ApiErrorBody {
  error?: string;
  [key: string]: unknown;
}

declare global {
  interface Window {
    dataLayer?: Array<Record<string, unknown>>;
    ShinextBanners?: Banner[];
    SHINEXT_FIREBASE_CONFIG?: FirebaseConfig;
    SHINEXT_FIREBASE_CAPABILITIES?: { functions?: boolean; storage?: boolean };
    __SHINEXT_FIREBASE_EMULATORS_CONNECTED__?: boolean;
  }
}

export interface FirebaseConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
  storageBucket: string;
  messagingSenderId?: string;
  appId: string;
}
