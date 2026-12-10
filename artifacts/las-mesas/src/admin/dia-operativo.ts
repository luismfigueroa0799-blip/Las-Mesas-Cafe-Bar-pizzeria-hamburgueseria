const canarias=new Intl.DateTimeFormat('en-CA',{timeZone:'Atlantic/Canary',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',hourCycle:'h23'});
export function diaOperativo(instante:Date):string{
  if(!Number.isFinite(instante.getTime()))return '';
  const partes=Object.fromEntries(canarias.formatToParts(instante).map(x=>[x.type,x.value]));
  const dia=new Date(Date.UTC(+partes.year,+partes.month-1,+partes.day-(+partes.hour<5?1:0)));
  return dia.toISOString().slice(0,10);
}
