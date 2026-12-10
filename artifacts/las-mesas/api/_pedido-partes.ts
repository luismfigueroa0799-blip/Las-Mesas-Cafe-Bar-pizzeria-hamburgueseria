import { estacion } from './_comandas.js';

type Producto = Record<string,any>;
let preparada:Promise<void>|undefined;
export function prepararPartes(pool:any):Promise<void>{
  if(!preparada)preparada=pool.query(`alter table public.pedidos
    add column if not exists estado_cocina text not null default 'pendiente',
    add column if not exists barra_listo boolean not null default false`)
    .then(()=>undefined).catch((e:unknown)=>{preparada=undefined;throw e;});
  return preparada!;
}
function productosGuardados(valor:unknown):Producto[]{
  let items: any=valor;
  if(typeof items==='string'){try{items=JSON.parse(items);}catch{return [];}}
  if(!Array.isArray(items))items=items?.items;
  return Array.isArray(items)?items.filter(x=>x&&typeof x==='object'):[];
}
const normalizar=(s:unknown)=>String(s??'').trim().normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLowerCase();
const bebida=new Set(['bebidas','cafes','cervezas','licores','vinos']);
let memoriaCategorias:Map<string,string>|undefined;
let caduca=0;
let consultando:Promise<Map<string,string>>|undefined;
export async function leerCategoriasCarta():Promise<Map<string,string>>{
  if(Date.now()<caduca)return memoriaCategorias??new Map();
  if(consultando)return consultando;
  const clave=process.env.SUPABASE_SECRET_KEY??process.env.SUPABASE_SERVICE_ROLE_KEY;
  if(!clave)return memoriaCategorias??new Map();
  const url=(process.env.SUPABASE_URL||'https://fohxajfpnriusuybdteu.supabase.co').replace(/\/+$/,'');
  consultando=(async()=>{
    try{
      const r=await fetch(url+'/rest/v1/productos?select=nombre,categoria&order=id',{
        headers:{apikey:clave,Authorization:'Bearer '+clave,Accept:'application/json'},signal:AbortSignal.timeout(2500),
      });
      if(r.ok){
        const filas=await r.json();
        if(Array.isArray(filas)&&filas.length){
          memoriaCategorias=new Map(filas.filter(x=>x?.nombre&&x?.categoria).map(x=>[normalizar(x.nombre),normalizar(x.categoria)]));
          caduca=Date.now()+60_000;
        }
      }
    }catch{/* An unavailable catalog must not hide an order. */}
    if(!memoriaCategorias||Date.now()>=caduca)caduca=Date.now()+10_000;
    return memoriaCategorias??new Map<string,string>();
  })().finally(()=>{consultando=undefined;});
  return consultando;
}
const idProducto=(x:Producto)=>String(x.id??x.producto_id??x.product_id??'').trim();
export async function repartirPedidos(pool:any,filas:any[],leerCategorias=leerCategoriasCarta){
  const listas=filas.map(f=>productosGuardados(f.productos));
  const ids=[...new Set(listas.flatMap(list=>list.map(idProducto)).filter(Boolean))];
  const catalogo=ids.length?await pool.query('select id::text as id,name,category_id from public.products where id::text=any($1::text[])',[ids]):{rows:[]};
  const porId=new Map<string,{name:string;category_id:unknown}>(catalogo.rows.map((r:any)=>[String(r.id),r]));
  const categorias=filas.length&&listas.some(ls=>ls.length)?await leerCategorias():new Map<string,string>();
  return filas.map((fila,i)=>{
    const productos=listas[i].map(x=>{
      const ficha=porId.get(idProducto(x));
      const nombre=String(ficha?.name||x.nombre||x.name||x.producto||'').replace(/\s*\(Premio de la ruleta\)$/i,'');
      const grupo=categorias.get(normalizar(nombre))||normalizar(x.categoria);
      return {...x,estacion:grupo?(bebida.has(grupo)?'barra':'cocina'):estacion(ficha?.category_id??x.category_id??x.categoria_id,nombre)};
    });
    const requiereBarra=productos.some(p=>p.estacion==='barra');
    const requiereCocina=!productos.length||productos.some(p=>p.estacion==='cocina');
    return {...fila,productos,requiereBarra,requiereCocina,barraLista:fila.barra_listo===true};
  });
}
