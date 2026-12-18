import { useEffect, useRef, useState } from 'react';
import { ImagePlus, Loader2, Trash2, X } from 'lucide-react';
import { CATEGORIES } from '@/products';
import './producto-opciones-editor.css';

/**
 * Formulario de edicion de un producto de la carta (tabla products de
 * Neon).
 *
 * Sirve para crear un producto nuevo (vacio) y para editar uno existente.
 * Los campos son: nombre, descripcion, precio, imagen y categoria.
 *
 * La imagen se sube desde el dispositivo (galeria o camara del movil) a
 * Cloudinary: se elige el fichero, se reduce en el navegador y se sube.
 * La url que devuelve el servidor es la que se guarda en image_url.
 */

export interface ProductoEditor {
  id: number | null;
  nombre: string;
  descripcion: string;
  precio: number;
  imagen: string | null;
  categoria_id: number | null;
  disponible: boolean;
  option_group_ids?: string[];
}

interface Props {
  producto: ProductoEditor | null;
  incrustado?: boolean;
  token: string;
  gruposDisponibles?: Array<{ id: string; name: string; type: string; max: number }>;
  onGuardar: (datos: ProductoEditor) => Promise<void>;
  onBorrar: (id: number) => Promise<void>;
  onCerrar: () => void;
}

/** Lado máximo de la imagen que se sube (se reduce en el navegador). */
const LADO_MAXIMO = 1600;
const normalizarGrupo = (value: string) => value.trim().toLocaleLowerCase('es').normalize('NFD').replace(/[\u0300-\u036f]/g, '');
/** Peso de la imagen ya reducida. */
const CALIDAD = 0.88;

const vacio = (): ProductoEditor => ({
  id: null,
  nombre: '',
  descripcion: '',
  precio: 0,
  imagen: null,
  categoria_id: CATEGORIES[0]?.id ?? null,
  disponible: true,
  option_group_ids: [],
});

/**
 * Lee la imagen del dispositivo y la reduce para que pese poco (las fotos de
 * movil pueden pesar 5 MB) y para que la carta cargue rapido.
 */
async function reducirImagen(fichero: File): Promise<string> {
  const url = URL.createObjectURL(fichero);
  try {
    const img = await new Promise<HTMLImageElement>((resolver, rechazar) => {
      const imagen = new Image();
      imagen.onload = () => resolver(imagen);
      imagen.onerror = () => rechazar(new Error('No se ha podido leer la imagen'));
      imagen.src = url;
    });

    const escala = Math.min(1, LADO_MAXIMO / Math.max(img.naturalWidth, img.naturalHeight, 1));
    const ancho = Math.max(1, Math.round((img.naturalWidth || LADO_MAXIMO) * escala));
    const alto = Math.max(1, Math.round((img.naturalHeight || LADO_MAXIMO) * escala));

    const lienzo = document.createElement('canvas');
    lienzo.width = ancho;
    lienzo.height = alto;
    const ctx = lienzo.getContext('2d');
    if (!ctx) throw new Error('El navegador no deja preparar la imagen');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, ancho, alto);
    ctx.drawImage(img, 0, 0, ancho, alto);

    return lienzo.toDataURL('image/jpeg', CALIDAD);
  } finally {
    URL.revokeObjectURL(url);
  }
}

const ProductoEditorForm: React.FC<Props> = ({ producto, token, gruposDisponibles, onGuardar, onBorrar, onCerrar, incrustado = false }) => {
  const [datos, setDatos] = useState<ProductoEditor>(producto ?? vacio());
  const [error, setError] = useState('');
  const [guardando, setGuardando] = useState(false);
  const [borrando, setBorrando] = useState(false);
  const [subiendo, setSubiendo] = useState(false);
  const [fotoSubida, setFotoSubida] = useState(false);
  const [previa, setPrevia] = useState<string>('');
  const [confirmarBorrado, setConfirmarBorrado] = useState(false);
  const [buscarGrupos, setBuscarGrupos] = useState(false);
  const [busquedaGrupo, setBusquedaGrupo] = useState('');
  const inputFichero = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setDatos(producto ?? vacio());
    setPrevia(producto?.imagen ?? '');
    setFotoSubida(false);
    setError('');
    setConfirmarBorrado(false);
    setBuscarGrupos(false);
    setBusquedaGrupo('');
  }, [producto]);

  // Cerrar con la tecla Escape
  useEffect(() => {
    if (incrustado) return;
    const alPulsar = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCerrar();
    };
    window.addEventListener('keydown', alPulsar);
    return () => window.removeEventListener('keydown', alPulsar);
  }, [onCerrar, incrustado]);

  function cambiar(campo: keyof ProductoEditor, valor: string | number | boolean | null) {
    setDatos((previo) => ({ ...previo, [campo]: valor }));
    setError('');
  }

  const idsAsignados = [...new Set((datos.option_group_ids ?? []).map(String))];
  const gruposPorId = new Map((gruposDisponibles ?? []).map(g => [String(g.id), g]));
  const consultaGrupo = normalizarGrupo(busquedaGrupo);
  const candidatos = buscarGrupos && consultaGrupo.length >= 2
    ? (gruposDisponibles ?? []).filter(g => !idsAsignados.includes(String(g.id)) &&
        consultaGrupo.split(/\s+/).every(termino => normalizarGrupo(g.name).includes(termino)))
    : [];
  function actualizarListaGrupo(id: string, marcado: boolean) {
    setDatos(previo => {
      const actuales = (previo.option_group_ids ?? []).map(String);
      return { ...previo, option_group_ids: marcado ? [...new Set([...actuales, id])] : actuales.filter(x => x !== id) };
    });
  }

  /** Elegir imagen del dispositivo, reducirla y subirla al almacen. */
  async function elegirImagen(e: React.ChangeEvent<HTMLInputElement>) {
    const fichero = e.target.files?.[0];
    if (!fichero || subiendo || guardando) return;
    setSubiendo(true);
    setError('');
    try {
      const base64 = await reducirImagen(fichero);

      const r = await fetch('/api/admin/upload', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
        body: JSON.stringify({ nombre: fichero.name, contenido: base64 }),
      });
      const texto = await r.text();
      let respuesta: any = null;
      try {
        respuesta = JSON.parse(texto);
      } catch {
        /* respuesta no json */
      }
      if (!r.ok || typeof respuesta?.url !== 'string' || !respuesta.url.startsWith('https://')) {
        throw new Error(respuesta?.error ?? 'No se pudo subir la imagen');
      }
      setDatos((previo) => ({ ...previo, imagen: respuesta.url }));
      setPrevia(respuesta.url);
      setFotoSubida(true);
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      setSubiendo(false);
      if (inputFichero.current) inputFichero.current.value = '';
    }
  }

  /** Quitar la imagen del producto (de la ficha, no del almacen). */
  function quitarImagen() {
    setDatos((previo) => ({ ...previo, imagen: null }));
    setPrevia('');
    setFotoSubida(false);
  }

  async function guardar(e: React.FormEvent) {
    e.preventDefault();
    if (subiendo) {
      setError('Espera a que termine de subir la imagen');
      return;
    }
    setGuardando(true);
    setError('');
    try {
      await onGuardar(datos);
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
    } finally {
      setGuardando(false);
    }
  }

  async function borrar() {
    if (!datos.id) return;
    setBorrando(true);
    setError('');
    try {
      await onBorrar(datos.id);
    } catch (error) {
      setError(error instanceof Error ? error.message : String(error));
      setConfirmarBorrado(false);
    } finally {
      setBorrando(false);
    }
  }

  const esNuevo = datos.id === null;

  const ficha = (
      <div
        className={incrustado ? 'lm-editor-carta' : 'admin-modal'}
        onClick={(e) => e.stopPropagation()}
        role={incrustado ? 'region' : 'dialog'}
        aria-modal={incrustado ? undefined : true}
        aria-label={esNuevo ? 'Nuevo producto' : 'Editar producto'}
      >
        <header className="admin-modal-cabecera">
          <h2>{esNuevo ? 'Nuevo producto' : incrustado ? 'Ficha del producto' : 'Editar producto'}</h2>
          <button type="button" className="cart-close" onClick={onCerrar} aria-label="Cerrar">
            <X size={20} />
          </button>
        </header>

        <form className="admin-modal-cuerpo" onSubmit={guardar}>
          <div className={incrustado ? 'lm-carta-ficha-arriba' : undefined}>
          {/* ---- Imagen: del dispositivo (galeria o camara) ---- */}
          <div className="admin-field">
            <span>Imagen</span>

            <div className="admin-imagen-zona">
              {previa ? (
                <div className="admin-imagen-previa">
                  <img src={previa} alt="Vista previa de la imagen" />
                  <button
                    type="button"
                    className="admin-imagen-quitar"
                    onClick={quitarImagen}
                    disabled={subiendo || guardando}
                    aria-label="Quitar la imagen"
                  >
                    <Trash2 size={15} />
                  </button>
                </div>
              ) : (
                <div className="admin-imagen-vacia">
                  <ImagePlus size={26} />
                  <span>Sin imagen</span>
                </div>
              )}

              <div className="admin-imagen-acciones">
                <input
                  id="input-producto-imagen"
                  ref={inputFichero}
                  type="file"
                  accept="image/*"
                  className="admin-input-fichero"
                  onChange={(e) => void elegirImagen(e)}
                  data-testid="input-producto-imagen"
                  disabled={subiendo || guardando}
                />
                <button
                  type="button"
                  className="admin-boton admin-boton-claro admin-boton-fichero"
                  disabled={subiendo || guardando}
                  onClick={() => inputFichero.current?.click()}
                >
                  {subiendo ? (
                    <>
                      <Loader2 size={16} className="admin-girando" /> Subiendo…
                    </>
                  ) : (
                    <>
                      <ImagePlus size={16} /> {previa ? 'Cambiar imagen' : 'Subir imagen'}
                    </>
                  )}
                </button>
                <small className="admin-pista" role="status">
                  {fotoSubida ? 'Foto subida. Pulsa Guardar para aplicarla.' : 'Elige una foto desde tu dispositivo.'}
                </small>
              </div>
            </div>
          </div>

          <div className={incrustado ? 'lm-carta-ficha-datos' : undefined}>
          <label className="admin-field">
            <span>Nombre *</span>
            <input
              type="text"
              value={datos.nombre}
              onChange={(e) => cambiar('nombre', e.target.value)}
              placeholder="La suprema"
              required
              autoFocus
              data-testid="input-producto-nombre"
            />
          </label>

          <div className="admin-dos-campos">
            <label className="admin-field">
              <span>Precio (€) *</span>
              <input
                type="number"
                min="0"
                step="0.01"
                inputMode="decimal"
                value={String(datos.precio)}
                onChange={(e) => cambiar('precio', Number(e.target.value))}
                placeholder="6.50"
                required
                data-testid="input-producto-precio"
              />
            </label>

            <label className="admin-field">
              <span>Categoría</span>
              <select
                value={datos.categoria_id === null ? '' : String(datos.categoria_id)}
                onChange={(e) =>
                  cambiar('categoria_id', e.target.value === '' ? null : Number(e.target.value))
                }
                data-testid="select-producto-categoria"
              >
                <option value="">— Sin categoría —</option>
                {CATEGORIES.map((c) => (
                  <option key={c.id ?? c.slug} value={c.id ?? ''}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
          </div>


          </div>
          </div>
          <label className="admin-field">
            <span>Descripción</span>
            <textarea
              value={datos.descripcion}
              onChange={(e) => cambiar('descripcion', e.target.value)}
              placeholder="Queso, huevo, bacon, tomate natural..."
              rows={3}
              data-testid="input-producto-descripcion"
            />
          </label>


          <label className="admin-check">
            <input
              type="checkbox"
              checked={datos.disponible}
              onChange={(e) => cambiar('disponible', e.target.checked)}
            />
            <span>Disponible (si lo quitas, sale como AGOTADO en la carta)</span>
          </label>

          {error && <p className="admin-error">{error}</p>}

          <section className="editor-grupos" aria-label="Opciones del producto">
            <div className="editor-grupos-cabecera">
              <strong>Opciones del producto</strong>
              {(gruposDisponibles ?? []).length > 0 && (
                <button type="button" className="admin-boton admin-boton-claro"
                  aria-expanded={buscarGrupos} onClick={() => { setBuscarGrupos(!buscarGrupos); setBusquedaGrupo(''); }}>
                  {buscarGrupos ? 'Cerrar búsqueda' : '+ Añadir grupo'}
                </button>
              )}
            </div>
            {idsAsignados.length === 0 ? <p>Este producto no tiene opciones asignadas.</p> : (
              <ul className="editor-grupos-lista">
                {idsAsignados.map(id => {
                  const g = gruposPorId.get(id);
                  return <li key={id}><span>{g?.name ?? ('Grupo ' + id)}</span>
                    <button type="button" aria-label={'Quitar ' + (g?.name ?? ('grupo ' + id))}
                      onClick={() => actualizarListaGrupo(id, false)}>Quitar</button>
                  </li>;
                })}
              </ul>
            )}
            {buscarGrupos && <div className="editor-grupos-busqueda">
              <label>Buscar grupo de opciones
                <input type="search" value={busquedaGrupo} placeholder="Escribe el nombre del grupo"
                  onChange={e => setBusquedaGrupo(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter') e.preventDefault(); }} />
              </label>
              {consultaGrupo.length < 2 ? <p>Escribe al menos 2 letras para buscar.</p> :
                candidatos.length === 0 ? <p>No hay grupos disponibles que coincidan.</p> :
                <ul className="editor-grupos-lista">
                  {candidatos.slice(0,8).map(g => <li key={g.id}>
                    <span>{g.name}</span>
                    <button type="button" aria-label={'Añadir ' + g.name}
                      onClick={() => actualizarListaGrupo(String(g.id), true)}>Añadir</button>
                  </li>)}
                </ul>}
              {candidatos.length > 8 && <p>Escribe un nombre más concreto para ver menos resultados.</p>}
            </div>}
            {((gruposDisponibles ?? []).length === 0 || buscarGrupos) &&
              <a href="/admin/opciones" className="editor-grupos-link">Gestionar grupos</a>}
          </section>
          {incrustado && <details className="lm-carta-mini"><summary>Vista previa del producto</summary><div>{previa && <img src={previa} alt="" />}<span><strong>{datos.nombre || 'Nombre del producto'}</strong><br />{new Intl.NumberFormat('es-ES', {style:'currency',currency:'EUR'}).format(datos.precio)}{!datos.disponible && ' · Agotado'}{datos.descripcion && <p>{datos.descripcion}</p>}</span></div></details>}
          <footer className="admin-modal-pie">
            {!esNuevo && (
              <button
                type="button"
                className="admin-boton admin-boton-peligro"
                onClick={() => setConfirmarBorrado(true)}
                disabled={borrando}
              >
                <Trash2 size={16} /> {borrando ? 'Borrando…' : 'Borrar'}
              </button>
            )}

            {confirmarBorrado && (
              <span className="admin-confirmar">
                ¿Seguro?
                <button
                  type="button"
                  className="admin-boton admin-boton-peligro"
                  onClick={() => void borrar()}
                  disabled={borrando}
                >
                  Sí, borrar
                </button>
                <button
                  type="button"
                  className="admin-boton admin-boton-claro"
                  onClick={() => setConfirmarBorrado(false)}
                >
                  Cancelar
                </button>
              </span>
            )}

            <div className="admin-modal-acciones">
              <button type="button" className="admin-boton admin-boton-claro" onClick={onCerrar}>
                Cancelar
              </button>
              <button type="submit" className="admin-boton" disabled={guardando || subiendo}>
                {guardando ? 'Guardando…' : 'Guardar'}
              </button>
            </div>
          </footer>
        </form>
      </div>
  );
  return incrustado ? ficha : <div className="admin-modal-fondo" onClick={onCerrar} role="presentation">{ficha}</div>;
};

export default ProductoEditorForm;
