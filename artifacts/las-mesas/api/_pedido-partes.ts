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
const idProducto=(x:Producto)=>String(x.id??x.producto_id??x.product_id??'').trim();
export async function repartirPedidos(pool:any,filas:any[]){
  const listas=filas.map(f=>productosGuardados(f.productos));
  const ids=[...new Set(listas.flatMap(list=>list.map(idProducto)).filter(Boolean))];
  const catalogo=ids.length?await pool.query('select id::text as id,category_id from public.products where id::text=any($1::text[])',[ids]):{rows:[]};
  const categorias=new Map<string,unknown>(catalogo.rows.map((r:any)=>[String(r.id),r.category_id]));
  return filas.map((fila,i)=>{
    const productos=listas[i].map(x=>({...x,estacion:estacion(categorias.get(idProducto(x))??x.category_id??x.categoria_id,String(x.nombre??x.name??x.producto??''))}));
    const requiereBarra=productos.some(p=>p.estacion==='barra');
    const requiereCocina=!productos.length||productos.some(p=>p.estacion==='cocina');
    return {...fila,productos,requiereBarra,requiereCocina,barraLista:fila.barra_listo===true};
  });
}
