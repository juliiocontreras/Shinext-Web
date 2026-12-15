const ALLOWED_ORIGINS=new Set([
  "https://shinext.site","https://www.shinext.site","https://shinext.pages.dev","https://shinex-e0c1f.web.app",
  "http://localhost:5000","http://127.0.0.1:5000"
]);

// Ubicación opcional del prestador (Saltillo y alrededores). Fuera de la
// caja se rechaza para no guardar coordenadas basura.
function validLatLon(lat,lon){
  const la=Number(lat),lo=Number(lon);
  return Number.isFinite(la)&&Number.isFinite(lo)&&la>=24.5&&la<=26.5&&lo>=-102.5&&lo<=-99.5;
}

function cors(request){
  const origin=request.headers.get("Origin")||"";
  return {
    "Content-Type":"application/json; charset=utf-8",
    "Access-Control-Allow-Origin":ALLOWED_ORIGINS.has(origin)?origin:"https://shinext.site",
    "Access-Control-Allow-Headers":"Authorization, Content-Type",
    "Access-Control-Allow-Methods":"GET,POST,OPTIONS",
    "Vary":"Origin",
  };
}
function json(request,body,status=200){return new Response(JSON.stringify(body),{status,headers:cors(request)});}
function clean(value,max=160){return String(value??"").trim().slice(0,max);}
function normalizeZone(value){return clean(value).toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g,"");}

// Catálogo cerrado de zonas, aprobado por Julio 2026-12-03. La misma
// lista vive en src/lib/zones.ts y en cloudflare/shinext-dispatch.js:
// si cambia aquí, cambia en los tres sitios.
const ZONES=["Centro","Norte","Sur","Oriente","Poniente","Ramos Arizpe","Arteaga"];
function isZone(value){return ZONES.some(zone=>normalizeZone(zone)===normalizeZone(value));}

// Verificación de sesión propia (migración fuera de Firebase, fase 1):
// JWT HS256 firmado por shinext-auth con AUTH_JWT_SECRET (mismo secreto en
// auth/admin/provider) + cuenta existente y activa en D1. El rol
// autoritativo es el de la base. Esta función se duplica en
// shinext-admin.js y shinext-provider.js: si cambia aquí, cambia en ambos.
function b64urlDecode(input){const b=input.replace(/-/g,"+").replace(/_/g,"/")+"=".repeat((4-input.length%4)%4);return Uint8Array.from(atob(b),c=>c.charCodeAt(0));}
async function verifySession(request,env){
  const auth=request.headers.get("Authorization")||"";
  if(!auth.startsWith("Bearer "))throw new Error("unauthenticated");
  const parts=auth.slice(7).split(".");
  if(parts.length!==3)throw new Error("unauthenticated");
  let header,payload;
  try{
    header=JSON.parse(new TextDecoder().decode(b64urlDecode(parts[0])));
    payload=JSON.parse(new TextDecoder().decode(b64urlDecode(parts[1])));
  }catch{throw new Error("unauthenticated");}
  if(header.alg==="RS256")throw new Error("legacy_session");
  if(header.alg!=="HS256")throw new Error("unauthenticated");
  const key=await crypto.subtle.importKey("raw",new TextEncoder().encode(env.AUTH_JWT_SECRET),{name:"HMAC",hash:"SHA-256"},false,["verify"]);
  const valid=await crypto.subtle.verify("HMAC",key,b64urlDecode(parts[2]),new TextEncoder().encode(parts[0]+"."+parts[1]));
  const now=Math.floor(Date.now()/1000);
  if(!valid||payload.iss!=="shinext-auth"||!payload.sub||payload.exp<=now)throw new Error("unauthenticated");
  const account=await env.DB.prepare("SELECT id,email,role,display_name,active FROM accounts WHERE id=?").bind(payload.sub).first();
  if(!account||account.active!==1)throw new Error("unauthenticated");
  return account;
}

async function verifyWorker(request,env){
  const account=await verifySession(request,env);
  if(account.role!=="worker")throw new Error("forbidden");
  return account;
}

async function saveProfile(request,env,user){
  const body=await request.json();
  const uid=user.id;
  // Actualización parcial (fase 1 de la migración): solo se tocan los
  // campos que vienen en el cuerpo. El portal ya no conoce zona/modo
  // desde Firestore y no debe pisar lo que Reclutamiento registre en la
  // fase 3; al crear la fila se usan valores por defecto.
  const existing=await env.DB.prepare("SELECT uid,display_name,zone,service_mode,service_types,lat,lon FROM providers WHERE uid=?").bind(uid).first();
  const displayName=body.displayName!==undefined?clean(body.displayName,120):(existing?.display_name||"");
  const zone=body.zone!==undefined?clean(body.zone,120):(existing?.zone||"");
  if(zone&&!isZone(zone)){
    return json(request,{error:"Elige una zona válida."},400);
  }
  const mode=body.serviceMode!==undefined
    ?(body.serviceMode==="shinext_partner"?"shinext_partner":"independent")
    :(existing?.service_mode||"independent");
  const types=body.serviceTypes!==undefined&&Array.isArray(body.serviceTypes)
    ?body.serviceTypes.filter(value=>["home","airbnb","office","commerce","industrial","all"].includes(value)).slice(0,6)
    :null;
  const serviceTypes=types&&types.length?JSON.stringify(types):(existing?.service_types||'["all"]');
  // lat/lon opcionales: solo se guardan si vienen válidos; si el prestador
  // los borra (null explícito) se limpian, si no vienen no se tocan.
  const hasCoords=body.lat!==undefined||body.lon!==undefined;
  const coordsValid=hasCoords&&validLatLon(body.lat,body.lon);
  if(hasCoords&&body.lat!==null&&body.lon!==null&&!coordsValid){
    return json(request,{error:"Ubicación fuera del área de servicio."},400);
  }
  const lat=coordsValid?Number(body.lat):body.lat===null?null:(existing?.lat??null);
  const lon=coordsValid?Number(body.lon):body.lon===null?null:(existing?.lon??null);
  await env.DB.prepare(`INSERT INTO providers(uid,display_name,zone,service_mode,service_types,active,rating,weekly_load,updated_at,lat,lon)
    VALUES(?,?,?,?,?,1,5,0,?,?,?)
    ON CONFLICT(uid) DO UPDATE SET
      display_name=excluded.display_name,
      zone=excluded.zone,
      service_mode=excluded.service_mode,
      service_types=excluded.service_types,
      active=1,
      lat=excluded.lat,
      lon=excluded.lon,
      updated_at=excluded.updated_at`)
    .bind(uid,displayName,zone,mode,serviceTypes,new Date().toISOString(),lat,lon).run();
  return json(request,{ok:true,hasLocation:lat!=null});
}

async function saveAvailability(request,env,user){
  const uid=user.id;
  const body=await request.json();
  const slots=Array.isArray(body.slots)?body.slots.slice(0,40):[];
  await env.DB.prepare("DELETE FROM provider_availability WHERE provider_uid=?").bind(uid).run();
  for(const slot of slots){
    const weekday=Number(slot.weekday);
    const timeWindow=clean(slot.timeWindow,40);
    if(weekday<0||weekday>6||!["morning","afternoon","evening"].includes(timeWindow))continue;
    await env.DB.prepare("INSERT OR REPLACE INTO provider_availability(provider_uid,weekday,time_window,available) VALUES(?,?,?,1)")
      .bind(uid,weekday,timeWindow).run();
  }
  return json(request,{ok:true,count:slots.length});
}

async function getProfileSummary(request,env,user){
  const uid=user.id;
  const profile=await env.DB.prepare("SELECT display_name,rating,completed_services,service_mode,service_types,zone,lat,lon FROM providers WHERE uid=?").bind(uid).first();
  let serviceTypes=[];
  try{serviceTypes=JSON.parse(profile?.service_types||"[]");}catch{}
  return json(request,{
    display_name:profile?.display_name||"",
    rating:Number(profile?.rating||0),
    completed_services:Number(profile?.completed_services||0),
    service_mode:profile?.service_mode||"independent",
    service_types:Array.isArray(serviceTypes)?serviceTypes:[],
    zone:profile?.zone||"",
    lat:profile?.lat??null,
    lon:profile?.lon??null,
    hasLocation:profile?.lat!=null&&profile?.lon!=null,
  });
}

async function listOffers(request,env,user){
  const uid=user.id;
  const rows=await env.DB.prepare(`SELECT
    o.id,o.status,o.rank,o.score,o.client_price,o.commission_rate,o.worker_earning,
    l.id AS lead_id,l.service_type,l.cleaning_level,l.zone,l.requested_date,l.time_window,
    l.space_size,l.frequency,l.supplies_source
    FROM offers o JOIN leads l ON l.id=o.lead_id
    WHERE o.provider_uid=? AND o.status IN ('pending','accepted')
    ORDER BY CASE o.status WHEN 'accepted' THEN 0 ELSE 1 END,o.created_at DESC
    LIMIT 50`).bind(uid).all();
  return json(request,{offers:rows.results||[]});
}

async function respondOffer(request,env,user,offerId){
  const uid=user.id;
  const body=await request.json();
  const decision=body.decision==="accept"?"accept":body.decision==="reject"?"reject":"";
  if(!decision)return json(request,{error:"Respuesta inválida."},400);

  const offer=await env.DB.prepare("SELECT lead_id,status,worker_earning FROM offers WHERE id=? AND provider_uid=?")
    .bind(offerId,uid).first();
  if(!offer||offer.status!=="pending")return json(request,{error:"La oferta ya no está disponible."},409);
  if(decision==="accept"&&Number(offer.worker_earning||0)<=0)return json(request,{error:"La oferta aún no tiene pago confirmado."},409);

  const now=new Date().toISOString();
  if(decision==="reject"){
    await env.DB.prepare("UPDATE offers SET status='rejected',responded_at=? WHERE id=? AND provider_uid=? AND status='pending'")
      .bind(now,offerId,uid).run();
    return json(request,{ok:true,status:"rejected"});
  }

  const claim=await env.DB.prepare("UPDATE leads SET status='assigned',assigned_worker_uid=?,updated_at=? WHERE id=? AND status='pending'")
    .bind(uid,now,offer.lead_id).run();
  if(!claim.meta||Number(claim.meta.changes||0)!==1){
    await env.DB.prepare("UPDATE offers SET status='covered',responded_at=? WHERE id=?").bind(now,offerId).run();
    return json(request,{error:"El servicio ya fue tomado por otro prestador."},409);
  }
  await env.DB.prepare("UPDATE offers SET status='accepted',responded_at=? WHERE id=?").bind(now,offerId).run();
  await env.DB.prepare("UPDATE offers SET status='covered',responded_at=? WHERE lead_id=? AND id<>? AND status='pending'")
    .bind(now,offer.lead_id,offerId).run();
  await env.DB.prepare("UPDATE providers SET weekly_load=weekly_load+1,updated_at=? WHERE uid=?").bind(now,uid).run();
  return json(request,{ok:true,status:"accepted",leadId:offer.lead_id});
}

export default {
  async fetch(request,env){
    if(request.method==="OPTIONS")return new Response(null,{status:204,headers:cors(request)});
    const url=new URL(request.url);
    try{
      if(request.method==="GET"&&url.pathname==="/health")return json(request,{ok:true,service:"shinext-provider"});
      const user=await verifyWorker(request,env);
      if(request.method==="GET"&&url.pathname==="/me")return await getProfileSummary(request,env,user);
      if(request.method==="POST"&&url.pathname==="/profile")return await saveProfile(request,env,user);
      if(request.method==="POST"&&url.pathname==="/availability")return await saveAvailability(request,env,user);
      if(request.method==="GET"&&url.pathname==="/offers")return await listOffers(request,env,user);
      const match=url.pathname.match(/^\/offers\/([^/]+)\/respond$/);
      if(request.method==="POST"&&match)return await respondOffer(request,env,user,match[1]);
      return json(request,{error:"Not found"},404);
    }catch(error){
      const message=String(error?.message||error);
      if(message==="legacy_session")return json(request,{error:"Tu sesión anterior ya no es válida. Inicia sesión de nuevo.",code:"legacy_session"},401);
      if(message==="unauthenticated")return json(request,{error:"Inicia sesión."},401);
      if(message==="forbidden")return json(request,{error:"No autorizado."},403);
      return json(request,{error:"No se pudo completar la operación."},500);
    }
  }
};
