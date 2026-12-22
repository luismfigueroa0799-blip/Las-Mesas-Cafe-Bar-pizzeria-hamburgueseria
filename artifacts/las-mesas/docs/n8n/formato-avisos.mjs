// Aplica exclusivamente el formato de salida. No importa ni activa flujos.
import {readFileSync,writeFileSync} from 'node:fs';
import {pathToFileURL} from 'node:url';

const avisos = {
  'Solicitud de reserva (Neon) v1': {
    'Avisar al local por Telegram': '$json.mensaje',
  },
  'Solicitud de celebración (v5)': {
    'Send a text message': "$('Preparar aviso').first().json.mensaje",
    'Avisar seguimiento': "'⏰ Solicitud de celebración pendiente: ' + $json.codigo + '\\n' + $json.nombre + ' · ' + $json.tipo_evento + '\\nFecha: ' + $json.fecha_aproximada + ' · ' + $json.numero_personas + ' personas\\nContacto: ' + $json.contacto",
  },
};

export function textoTelegram(valor) {
  return String(valor ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// Solo se inserta en la expresión una referencia fija del mapa anterior.
// Los datos se leen en tiempo de ejecución y nunca se evalúan como plantilla.
export function protegerAvisos(original) {
  const copia=structuredClone(original);
  if(!Object.hasOwn(avisos,copia.name)) throw Error('Flujo no reconocido');
  if(copia.name.includes('reserva') && !copia.nodes.some(n=>n.name==='Responder sin duplicar'))
    throw Error('Usar la versión con deduplicación');
  const cambios=[];
  for(const [nombre,origen] of Object.entries(avisos[copia.name])){
    const nodos=copia.nodes.filter(n=>n.name===nombre && n.type==='n8n-nodes-base.telegram');
    if(nodos.length!==1)throw Error('Revisar nodo: '+nombre);
    const p=nodos[0].parameters;
    const formato="={{ String(("+origen+") ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;') }}";
    const anterior='={{ '+origen.replaceAll('\\n','\n')+' }}';
    if (![anterior,'={{ '+origen+' }}',formato].includes(p.text))throw Error('Plantilla distinta: '+nombre);
    if(p.additionalFields?.parse_mode && p.additionalFields.parse_mode!=='HTML')throw Error('Revisar formato: '+nombre);
    p.text=formato;
    p.additionalFields={...p.additionalFields,parse_mode:'HTML'};
    cambios.push({nombre,text:p.text,parse_mode:'HTML'});
  }
  return cambios;
}

if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href){
  const [, ,entrada,salida]=process.argv;
  if(!entrada||!salida)throw Error('Indica la exportación local y el parche de salida');
  const cambios=protegerAvisos(JSON.parse(readFileSync(entrada,'utf8')));
  writeFileSync(salida,JSON.stringify(cambios,null,2)+'\n',{flag:'wx'});
}
