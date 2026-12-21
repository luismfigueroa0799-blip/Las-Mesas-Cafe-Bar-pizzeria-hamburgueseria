-- Propuesta para una rama de Neon de staging. No se ha ejecutado en producción.
-- El flujo debe autenticar al emisor antes de invocar estas funciones.
CREATE TABLE IF NOT EXISTS public.lm_n8n_reserva_aviso (
  codigo text PRIMARY KEY CHECK (codigo ~ '^RES-[0-9A-F]{12}$'),
  estado text NOT NULL CHECK (estado IN ('enviando','enviado','reintentable','incierto')),
  ejecucion text NOT NULL,
  actualizado timestamptz NOT NULL DEFAULT now()
);

CREATE OR REPLACE FUNCTION public.lm_tomar_aviso(p_codigo text,p_ejecucion text)
RETURNS text LANGUAGE plpgsql AS $$
DECLARE actual text;
BEGIN
  IF p_ejecucion IS NULL OR p_ejecucion='' OR NOT EXISTS (
    SELECT 1 FROM public.solicitudes_reserva WHERE codigo=p_codigo AND estado='pendiente'
  ) THEN RETURN 'descartar'; END IF;
  INSERT INTO public.lm_n8n_reserva_aviso(codigo,estado,ejecucion)
  VALUES (p_codigo,'enviando',p_ejecucion)
  ON CONFLICT(codigo) DO UPDATE SET estado='enviando',ejecucion=excluded.ejecucion,actualizado=now()
    WHERE lm_n8n_reserva_aviso.estado='reintentable'
  RETURNING estado INTO actual;
  IF FOUND THEN RETURN 'enviar'; END IF;
  SELECT estado INTO actual FROM public.lm_n8n_reserva_aviso WHERE codigo=p_codigo;
  RETURN coalesce(actual,'incierto');
END;
$$;

CREATE OR REPLACE FUNCTION public.lm_cerrar_aviso(p_codigo text,p_ejecucion text,p_estado text)
RETURNS boolean LANGUAGE plpgsql AS $$
BEGIN
  IF p_estado IS NULL OR p_estado NOT IN ('enviado','reintentable','incierto') THEN RETURN false; END IF;
  UPDATE public.lm_n8n_reserva_aviso SET estado=p_estado,actualizado=now()
    WHERE codigo=p_codigo AND ejecucion=p_ejecucion AND estado='enviando';
  RETURN FOUND;
END;
$$;
REVOKE ALL ON FUNCTION public.lm_tomar_aviso(text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.lm_cerrar_aviso(text,text,text) FROM PUBLIC;

-- En n8n usar parámetros enlazados. Ejecutar cada llamada en su propio nodo y transacción.
-- SELECT public.lm_tomar_aviso($1, $2) AS decision;
-- SELECT public.lm_cerrar_aviso($1, $2, $3) AS registrado;
-- Otorgar EXECUTE al rol interno de n8n y solo los permisos de tabla necesarios.
