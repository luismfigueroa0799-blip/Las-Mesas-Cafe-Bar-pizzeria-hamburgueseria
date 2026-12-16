-- Las Mesas: base de fidelidad. Probar primero en un Neon aislado.
-- No hace altas, no emite pases y no envía avisos.
BEGIN;
CREATE SCHEMA IF NOT EXISTS lm_fidelidad;
REVOKE ALL ON SCHEMA lm_fidelidad FROM PUBLIC;

CREATE TABLE IF NOT EXISTS lm_fidelidad.tarjetas (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  codigo text NOT NULL UNIQUE CHECK (codigo ~ '^LM-[A-Z0-9]{8,24}$'),
  token_hash text NOT NULL UNIQUE CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  alta timestamptz NOT NULL DEFAULT now(),
  acepta_avisos boolean NOT NULL DEFAULT false,
  preferencia_actualizada timestamptz NOT NULL DEFAULT now(),
  activa boolean NOT NULL DEFAULT true
);

CREATE TABLE IF NOT EXISTS lm_fidelidad.premios (
  producto_id bigint PRIMARY KEY CHECK (producto_id > 0),
  habilitado boolean NOT NULL DEFAULT true
);
CREATE TABLE IF NOT EXISTS lm_fidelidad.sellos (
  pedido_id bigint PRIMARY KEY CHECK (pedido_id > 0),
  tarjeta_id uuid NOT NULL REFERENCES lm_fidelidad.tarjetas(id),
  fecha timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS fidelidad_sellos_tarjeta ON lm_fidelidad.sellos(tarjeta_id);
CREATE TABLE IF NOT EXISTS lm_fidelidad.canjes (
  solicitud_id uuid PRIMARY KEY,
  tarjeta_id uuid NOT NULL REFERENCES lm_fidelidad.tarjetas(id),
  producto_id bigint NOT NULL CHECK (producto_id > 0),
  producto_nombre text NOT NULL,
  sellos smallint NOT NULL DEFAULT 6 CHECK (sellos = 6),
  fecha timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS fidelidad_canjes_tarjeta ON lm_fidelidad.canjes(tarjeta_id);

CREATE TABLE IF NOT EXISTS lm_fidelidad.ofertas (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  titulo text NOT NULL CHECK (length(trim(titulo)) BETWEEN 1 AND 80),
  condiciones text NOT NULL CHECK (length(trim(condiciones)) BETWEEN 1 AND 500),
  empieza timestamptz NOT NULL DEFAULT now(),
  vence timestamptz NOT NULL,
  cancelada boolean NOT NULL DEFAULT false,
  CHECK (vence > empieza)
);
CREATE TABLE IF NOT EXISTS lm_fidelidad.ofertas_tarjetas (
  oferta_id uuid NOT NULL REFERENCES lm_fidelidad.ofertas(id),
  tarjeta_id uuid NOT NULL REFERENCES lm_fidelidad.tarjetas(id),
  asignada_en timestamptz NOT NULL DEFAULT now(),
  aviso_enviado_en timestamptz,
  canjeada_en timestamptz,
  PRIMARY KEY (oferta_id, tarjeta_id)
);
CREATE INDEX IF NOT EXISTS fidelidad_ofertas_por_tarjeta ON lm_fidelidad.ofertas_tarjetas(tarjeta_id);
ALTER TABLE lm_fidelidad.tarjetas ENABLE ROW LEVEL SECURITY;
ALTER TABLE lm_fidelidad.premios ENABLE ROW LEVEL SECURITY;
ALTER TABLE lm_fidelidad.sellos ENABLE ROW LEVEL SECURITY;
ALTER TABLE lm_fidelidad.canjes ENABLE ROW LEVEL SECURITY;
ALTER TABLE lm_fidelidad.ofertas ENABLE ROW LEVEL SECURITY;
ALTER TABLE lm_fidelidad.ofertas_tarjetas ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION lm_fidelidad.saldo(tarjeta uuid)
RETURNS bigint LANGUAGE sql STABLE SET search_path = pg_catalog, lm_fidelidad AS $$
  SELECT (SELECT count(*) FROM lm_fidelidad.sellos WHERE tarjeta_id=tarjeta)
         - (SELECT coalesce(sum(sellos),0) FROM lm_fidelidad.canjes WHERE tarjeta_id=tarjeta)
$$;

CREATE OR REPLACE FUNCTION lm_fidelidad.registrar_sello(tarjeta uuid, pedido bigint)
RETURNS text LANGUAGE plpgsql SET search_path = pg_catalog, lm_fidelidad AS $$
DECLARE alta_tarjeta timestamptz; estado_pedido text; fecha_pago timestamptz;
BEGIN
  SELECT alta INTO alta_tarjeta FROM lm_fidelidad.tarjetas
    WHERE id=tarjeta AND activa FOR UPDATE;
  IF NOT FOUND THEN RETURN 'tarjeta_no_valida'; END IF;
  SELECT lower(trim(p.estado::text)), c.cobrado_en INTO estado_pedido, fecha_pago
    FROM public.pedidos p JOIN public.jornada_cobros c
      ON c.origen='pedido' AND c.referencia=p.id::text
    WHERE p.id=pedido AND c.importe_cent>0
    FOR SHARE OF p,c;
  IF NOT FOUND OR estado_pedido IS NULL OR estado_pedido NOT IN ('pagado','paid')
     OR fecha_pago IS NULL OR fecha_pago<alta_tarjeta THEN RETURN 'pedido_no_elegible'; END IF;
  INSERT INTO lm_fidelidad.sellos(pedido_id,tarjeta_id) VALUES(pedido,tarjeta)
    ON CONFLICT (pedido_id) DO NOTHING;
  IF NOT FOUND THEN RETURN 'pedido_ya_sellado'; END IF;
  RETURN 'sellado';
END
$$;

CREATE OR REPLACE FUNCTION lm_fidelidad.canjear_premio(tarjeta uuid, producto bigint, solicitud uuid)
RETURNS text LANGUAGE plpgsql SET search_path = pg_catalog, lm_fidelidad AS $$
DECLARE nombre text;
BEGIN
  PERFORM 1 FROM lm_fidelidad.tarjetas WHERE id=tarjeta AND activa FOR UPDATE;
  IF NOT FOUND THEN RETURN 'tarjeta_no_valida'; END IF;
  IF EXISTS(SELECT 1 FROM lm_fidelidad.canjes WHERE solicitud_id=solicitud AND tarjeta_id=tarjeta AND producto_id=producto) THEN
    RETURN 'ya_canjeado';
  END IF;
  IF lm_fidelidad.saldo(tarjeta)<6 THEN RETURN 'faltan_sellos'; END IF;
  SELECT p.name INTO nombre FROM public.products p
    JOIN lm_fidelidad.premios pr ON pr.producto_id=p.id AND pr.habilitado
    WHERE p.id=producto AND p.is_available AND length(trim(p.name))>0 FOR SHARE OF p,pr;
  IF NOT FOUND THEN RETURN 'premio_no_disponible'; END IF;
  INSERT INTO lm_fidelidad.canjes(solicitud_id,tarjeta_id,producto_id,producto_nombre)
    VALUES(solicitud,tarjeta,producto,nombre) ON CONFLICT (solicitud_id) DO NOTHING;
  IF NOT FOUND THEN RETURN 'solicitud_duplicada'; END IF;
  RETURN 'canjeado';
END
$$;

CREATE OR REPLACE FUNCTION lm_fidelidad.canjear_oferta(tarjeta uuid, oferta uuid)
RETURNS boolean LANGUAGE plpgsql SET search_path = pg_catalog, lm_fidelidad AS $$
BEGIN
  UPDATE lm_fidelidad.ofertas_tarjetas ot SET canjeada_en=now()
    FROM lm_fidelidad.ofertas o, lm_fidelidad.tarjetas t
    WHERE ot.oferta_id=oferta AND ot.tarjeta_id=tarjeta AND ot.canjeada_en IS NULL
      AND o.id=ot.oferta_id AND NOT o.cancelada AND now()>=o.empieza AND now()<o.vence
      AND t.id=ot.tarjeta_id AND t.activa;
  RETURN FOUND;
END
$$;

REVOKE ALL ON ALL TABLES IN SCHEMA lm_fidelidad FROM PUBLIC;
REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA lm_fidelidad FROM PUBLIC;
COMMIT;
