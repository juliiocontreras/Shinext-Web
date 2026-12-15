const ALLOWED_ORIGINS=new Set([
  "https://shinext.site","https://www.shinext.site","https://shinext.pages.dev","https://shinex-e0c1f.web.app",
  "http://localhost:5000","http://127.0.0.1:5000"
]);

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

async function verifyStaff(request,env){
  const account=await verifySession(request,env);
  if(!["director","operations"].includes(String(account.role||"")))throw new Error("forbidden");
  return account;
}

async function listLeads(request,env){
  const rows=await env.DB.prepare(`SELECT l.id,l.service_type,l.cleaning_level,l.zone,l.requested_date,l.time_window,
    l.space_size,l.frequency,l.supplies_source,l.client_name,l.client_phone,l.client_email,l.status,
    l.assigned_worker_uid,l.client_price,l.commission_rate,l.worker_earning,l.payment_status,l.payment_amount,
    l.frequency,l.recurrence_status,l.repeat_of_lead_id,l.preferred_provider_uid,l.next_suggested_date,l.recurrence_confirmation_status,
    l.client_confirmation_status,l.client_confirmed_at,
    (SELECT COUNT(*) FROM service_reminders sr WHERE sr.lead_id=l.id AND sr.status='queued') AS queued_reminders,
    l.created_at,l.updated_at,p.rating AS provider_rating,p.completed_services
    FROM leads l
    LEFT JOIN providers p ON p.uid=l.assigned_worker_uid
    ORDER BY l.created_at DESC LIMIT 100`).all();
  return json(request,{leads:rows.results||[]});
}

async function updateStatus(request,env,leadId){
  const body=await request.json();
  const next=String(body.status||"");
  const allowed=new Set(["pending","assigned","confirmed","in_progress","completed","cancelled"]);
  if(!allowed.has(next))return json(request,{error:"Estado inválido."},400);
  const current=await env.DB.prepare("SELECT status,assigned_worker_uid FROM leads WHERE id=?").bind(leadId).first();
  if(!current)return json(request,{error:"Solicitud no encontrada."},404);

  const transitions={
    pending:new Set(["cancelled"]),
    assigned:new Set(["confirmed","cancelled"]),
    confirmed:new Set(["in_progress","cancelled"]),
    in_progress:new Set(["completed"]),
    completed:new Set(),
    cancelled:new Set(),
  };
  if(current.status!==next&&!transitions[current.status]?.has(next)){
    return json(request,{error:"La transición de estado no es válida."},409);
  }
  await env.DB.prepare("UPDATE leads SET status=?,updated_at=? WHERE id=?")
    .bind(next,new Date().toISOString(),leadId).run();
  return json(request,{ok:true,status:next});
}

export default {
  async fetch(request,env){
    if(request.method==="OPTIONS")return new Response(null,{status:204,headers:cors(request)});
    const url=new URL(request.url);
    try{
      if(request.method==="GET"&&url.pathname==="/health")return json(request,{ok:true,service:"shinext-admin"});
      await verifyStaff(request,env);
      if(request.method==="GET"&&url.pathname==="/leads")return await listLeads(request,env);
      const match=url.pathname.match(/^\/leads\/([^/]+)\/status$/);
      if(request.method==="POST"&&match)return await updateStatus(request,env,match[1]);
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
